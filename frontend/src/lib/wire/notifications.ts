/** The read scope of a committed mark-read (exactly the route's filter). */
export interface NotificationReadScope {
  read_at: string;
  all?: boolean;
  ids?: string[];
  bot_id?: string | null;
  approval_request_ids?: string[];
}
