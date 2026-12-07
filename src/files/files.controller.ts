import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { ApiTags } from '@nestjs/swagger';
import { IsOptional, IsString, IsUUID } from 'class-validator';
import { CurrentUser, Public } from '../common/decorators';
import { User } from '../entities';
import { FilesService, MAX_BYTES } from './files.service';

class UploadDto {
  @IsString() purpose: string;
  @IsOptional() @IsUUID() propertyId?: string;
}

@ApiTags('Files')
@Controller('files')
export class FilesController {
  constructor(private s: FilesService) {}
  /** multipart/form-data: fields `purpose`, optional `propertyId`, and the file in `file`. */
  @Post() @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: MAX_BYTES, files: 1 } }))
  upload(@CurrentUser() u: User, @Body() dto: UploadDto, @UploadedFile() file) { return this.s.upload(u, dto, file); }
  @Public() @Get(':id/link') link(@CurrentUser() u: User, @Param('id', ParseUUIDPipe) id: string) { return this.s.link(u || null, id); }
  @Public() @Get('raw/:id') async raw(@Param('id', ParseUUIDPipe) id: string, @Query('exp') exp: string, @Query('sig') sig: string, @Res() res) {
    const f = await this.s.raw(id, exp, sig);
    res.setHeader('Content-Type', f.mime);
    res.setHeader('Content-Disposition', `inline; filename="${f.filename}"`);
    res.setHeader('Cache-Control', 'private, max-age=60');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(f.buf);
  }
}
