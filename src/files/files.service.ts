import { BadRequestException, ForbiddenException, Injectable, NotFoundException, PayloadTooLargeException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { createHmac, randomUUID, timingSafeEqual } from 'crypto';
import { Repository } from 'typeorm';
import { FileRecord, Property, StaffMembership, Stay, User } from '../entities';
import { OPEN_STAY } from '../common/constants';
import { createStorage, FileStorage } from '../common/storage';

export const MAX_BYTES = 10 * 1024 * 1024;
const MAGIC: Record<string, (b: Buffer) => boolean> = {
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8,
  'image/png': (b) => b.slice(0, 8).toString('hex') === '89504e470d0a1a0a',
  'image/webp': (b) => b.slice(0, 4).toString() === 'RIFF' && b.slice(8, 12).toString() === 'WEBP',
  'application/pdf': (b) => b.slice(0, 4).toString() === '%PDF',
};
const PURPOSES = ['PROPERTY_MEDIA', 'ISSUE_PHOTO', 'PAYMENT_PROOF', 'DOCUMENT', 'EXPENSE', 'EVIDENCE'];

@Injectable()
export class FilesService {
  private store: FileStorage = createStorage();
  private secret = process.env.JWT_SECRET || 'dev-secret';
  constructor(
    @InjectRepository(FileRecord) private files: Repository<FileRecord>,
    @InjectRepository(Property) private props: Repository<Property>,
    @InjectRepository(StaffMembership) private members: Repository<StaffMembership>,
    @InjectRepository(Stay) private stays: Repository<Stay>,
  ) {}

  async upload(user: User, dto: { purpose: string; propertyId?: string }, file?: { originalname: string; mimetype: string; buffer: Buffer }) {
    if (!file) throw new BadRequestException({ code: 'NO_FILE', message: 'Choose a file to upload.' });
    const mime = file.mimetype; const buf = file.buffer;
    if (!PURPOSES.includes(dto.purpose)) throw new BadRequestException({ code: 'BAD_PURPOSE', message: 'Unsupported upload type.' });
    if (!MAGIC[mime]) throw new BadRequestException({ code: 'BAD_FILE_TYPE', message: 'Only JPG, PNG, WebP or PDF files are allowed.' });
    if (!buf.length) throw new BadRequestException({ code: 'EMPTY_FILE', message: 'The file is empty.' });
    if (buf.length > MAX_BYTES) throw new PayloadTooLargeException({ code: 'FILE_TOO_LARGE', message: 'Files must be 10 MB or smaller.' });
    if (!MAGIC[mime](buf)) throw new BadRequestException({ code: 'FILE_CONTENT_MISMATCH', message: 'The file content does not match its type.' });
    if (!dto.propertyId && user.role === 'RESIDENT') {
      // residents' uploads (payment proofs, issue photos) belong to their property so staff can review them
      const st = await this.stays.createQueryBuilder('s').where('s.residentId = :u AND s.status IN (:...st)', { u: user.id, st: OPEN_STAY }).getOne();
      dto.propertyId = st?.propertyId;
    }
    if (dto.propertyId) await this.assertPropertyAccess(user, dto.propertyId, true);
    if (dto.purpose === 'PROPERTY_MEDIA' && !(dto.propertyId && ['OWNER', 'STAFF'].includes(user.role)))
      throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Only property owners can upload gallery media.' });
    const key = randomUUID();
    await this.store.put(key, buf, mime);
    const rec = await this.files.save(this.files.create({
      propertyId: dto.propertyId ?? null, uploaderId: user.id, purpose: dto.purpose,
      filename: (file.originalname || 'file').replace(/[^\w.\- ]/g, '_').slice(0, 120), mime, size: buf.length, storageKey: key,
      isPublic: dto.purpose === 'PROPERTY_MEDIA' && mime.startsWith('image/'),
    }));
    return { id: rec.id, filename: rec.filename, mime: rec.mime, size: rec.size };
  }

  private async assertPropertyAccess(user: User, propertyId: string, forUpload = false) {
    const p = await this.props.findOne({ where: { id: propertyId } });
    if (!p) throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Not allowed.' });
    if (user.role === 'OWNER' && p.ownerId === user.id) return p;
    if (user.role === 'STAFF' && (await this.members.findOne({ where: { userId: user.id, propertyId, status: 'ACTIVE' } }))) return p;
    if (user.role === 'RESIDENT' && (await this.stays.createQueryBuilder('s').where('s.residentId = :u AND s.propertyId = :p AND s.status IN (:...st)', { u: user.id, p: propertyId, st: OPEN_STAY }).getCount())) return p;
    if (forUpload && user.role === 'PROSPECT') return p; // booking advance proof
    throw new ForbiddenException({ code: 'FORBIDDEN', message: "You don't have access to this file." });
  }

  private async canRead(user: User | null, f: FileRecord): Promise<boolean> {
    if (f.isPublic) {
      const p = f.propertyId ? await this.props.findOne({ where: { id: f.propertyId } }) : null;
      if (p?.listed && p.status === 'ACTIVE') return true;
    }
    if (!user) return false;
    if (f.uploaderId === user.id) return true;
    if (f.propertyId && ['OWNER', 'STAFF'].includes(user.role)) {
      try { await this.assertPropertyAccess(user, f.propertyId); return true; } catch { return false; }
    }
    return false;
  }

  /** Short-lived signed download link (SRS 20): authorization is checked when the link is issued. */
  async link(user: User | null, id: string) {
    const f = await this.files.findOne({ where: { id } });
    if (!f || !(await this.canRead(user, f))) throw new NotFoundException({ code: 'NOT_FOUND', message: 'File not found.' });
    const exp = Date.now() + (f.isPublic ? 3600_000 : 300_000);
    return { url: `/api/v1/files/raw/${id}?exp=${exp}&sig=${this.sign(id, exp)}`, expiresAt: exp };
  }
  /** Signed URL for published gallery images (no login needed, 1h). */
  publicUrl(id: string) { const exp = Math.floor(Date.now() / 3600_000 + 2) * 3600_000; return `/api/v1/files/raw/${id}?exp=${exp}&sig=${this.sign(id, exp)}`; }
  private sign(id: string, exp: number) { return createHmac('sha256', this.secret).update(`${id}.${exp}`).digest('hex'); }

  async raw(id: string, exp: string, sig: string) {
    const e = parseInt(exp, 10);
    const good = Buffer.from(this.sign(id, e)); const given = Buffer.from(sig || '');
    if (!e || e < Date.now() || good.length !== given.length || !timingSafeEqual(good, given))
      throw new ForbiddenException({ code: 'LINK_EXPIRED', message: 'This download link has expired.' });
    const f = await this.files.findOne({ where: { id } });
    if (!f) throw new NotFoundException({ code: 'NOT_FOUND', message: 'File not found.' });
    return { buf: await this.store.get(f.storageKey), mime: f.mime, filename: f.filename };
  }

  async listPropertyMedia(propertyId: string) {
    return this.files.find({ where: { propertyId, purpose: 'PROPERTY_MEDIA' }, order: { position: 'ASC', createdAt: 'ASC' } });
  }
  async removeMedia(propertyId: string, id: string) {
    const f = await this.files.findOne({ where: { id, propertyId, purpose: 'PROPERTY_MEDIA' } });
    if (!f) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Image not found.' });
    await this.files.remove(f); await this.store.remove(f.storageKey).catch(() => undefined);
  }
  async reorder(propertyId: string, ids: string[]) {
    for (let i = 0; i < ids.length; i++) await this.files.update({ id: ids[i], propertyId }, { position: i });
  }
}
