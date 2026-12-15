import { IsInt, IsOptional, IsPositive } from 'class-validator'

/** POST /mo/:id/bom-updates/ack — `seen_history_id`: the newest information
 *  History row the user saw in the modal; anything later stays unacknowledged
 *  (ruling 19, 2026-11-26). Must be a row of this MO. */
export class AckBomUpdatesDto {
  @IsOptional()
  @IsInt()
  @IsPositive()
  seen_history_id?: number
}
