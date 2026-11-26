import { IsISO8601, IsOptional } from 'class-validator'

/** POST /mo/:id/bom-updates/ack — `seen_until`: the newest information time the
 *  user saw in the modal; anything later stays unacknowledged (2026-11-26). */
export class AckBomUpdatesDto {
  @IsOptional()
  @IsISO8601()
  seen_until?: string
}
