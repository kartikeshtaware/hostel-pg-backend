import { EntityManager } from 'typeorm';
import { today } from './util';

/**
 * Bed availability for a given move-in date, computed from date-range allocations
 * (the same data the DB exclusion constraint protects).
 *  AVAILABLE      - free from `date` onwards
 *  VACANT_SOON    - occupied now but a stay end date is known and nothing follows it
 *  UNAVAILABLE    - occupied/reserved/out of service/cleaning
 */
export async function bedAvailability(em: EntityManager, propertyId: string, date: string = today()) {
  const rows = await em.query(
    `SELECT b.id, b.label, b.status, b."roomId", b."availableOn",
       r.number AS "roomNumber", r.type AS "roomType", r.capacity, r.rent, r.amenities, r."floorId",
       f.name AS "floorName",
       (SELECT MIN(COALESCE(a."endDate",'infinity'::date)) FROM bed_allocation a
          WHERE a."bedId" = b.id AND a.status='ACTIVE' AND a.kind='STAY' AND COALESCE(a."endDate",'infinity'::date) > $2::date) AS "stayEnds",
       EXISTS (SELECT 1 FROM bed_allocation a WHERE a."bedId" = b.id AND a.status='ACTIVE'
          AND daterange(a."startDate", COALESCE(a."endDate",'infinity'::date),'[)') && daterange($2::date,'infinity'::date,'[)')) AS "blocked",
       (SELECT MAX(COALESCE(a."endDate",'infinity'::date)) FROM bed_allocation a WHERE a."bedId" = b.id AND a.status='ACTIVE') AS "lastEnd"
     FROM bed b JOIN room r ON r.id = b."roomId" LEFT JOIN floor f ON f.id = r."floorId"
     WHERE b."propertyId" = $1 AND b.archived = false AND r.archived = false
     ORDER BY f.position NULLS FIRST, r.number, b.label`, [propertyId, date]);
  const now = today();
  return rows.map((b: any) => {
    let state = 'UNAVAILABLE';
    let availableOn: string | null = null;
    const lastEnd = b.lastEnd instanceof Date ? b.lastEnd.toISOString().slice(0, 10) : b.lastEnd;
    if (b.status === 'OUT_OF_SERVICE') state = 'UNAVAILABLE';
    else if (b.status === 'CLEANING_HOLD' && date <= now) state = 'UNAVAILABLE';
    else if (!b.blocked) state = 'AVAILABLE';
    else if (lastEnd && lastEnd !== 'infinity' && lastEnd > now) { state = 'VACANT_SOON'; availableOn = lastEnd; }
    return {
      id: b.id, label: b.label, status: b.status, roomId: b.roomId, roomNumber: b.roomNumber, roomType: b.roomType,
      capacity: b.capacity, rent: parseFloat(b.rent), amenities: b.amenities, floorId: b.floorId, floorName: b.floorName,
      state, availableOn,
    };
  });
}
