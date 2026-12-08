/** Reading the shipping company's status words (e.g. "Delivery Attempt Unsuccessful"). */
export const FAILED_ATTEMPT = /unsuccess|failed|attempt|not delivered|postpon|reschedul|no answer|customer not available|exception/i;
export const isFailedAttempt = (s?: string | null) => !!s && FAILED_ATTEMPT.test(s);
export const isReturned = (s?: string | null) => !!s && /undeliver|return|refus|rto|lost|damage/i.test(s);
/** delivered only when the word "delivered" (or later money steps) is there and it is not a failed attempt */
export const isDelivered = (s?: string | null) =>
  !!s && !isFailedAttempt(s) && !/undeliver|out for|ready for/i.test(s) && (/\bdelivered\b/i.test(s) || /settled|cashier|operation/i.test(s));
export const isOutForDelivery = (s?: string | null) => !!s && /out for/i.test(s);
/** Why Bosta could not deliver (its exception reason, kept in shipments.nok_location). */
export type ExceptionKind = "refused" | "rescheduled" | "no_answer" | "address" | "other";
export const exceptionKind = (reason?: string | null): ExceptionKind => {
  const r = (reason ?? "").toLowerCase();
  if (/cancel|refus|reject|don.?t want|not interested|product issue|changed (her|his)? ?mind/.test(r)) return "refused";
  if (/reschedul|postpon|later|another (day|time)|next week|travel/.test(r)) return "rescheduled";
  if (/no answer|not answer|unreachable|phone|closed|not available|not home|switched off/.test(r)) return "no_answer";
  if (/address|location|wrong|incomplete|area/.test(r)) return "address";
  return "other";
};
const KIND_LABEL: Record<ExceptionKind, string> = { refused: "Refused by customer", rescheduled: "Rescheduled by customer", no_answer: "Customer not answering", address: "Address problem", other: "Not delivered" };
const isException = (s?: string | null) => !!s && /^exception$/i.test(s.trim());
/** Bosta calls a failed delivery run "Exception"; show what it means (with Bosta's reason when we have it). */
export const courierLabel = (s?: string | null, reason?: string | null) =>
  !s ? s ?? null : isException(s) ? (reason ? `${KIND_LABEL[exceptionKind(reason)]} (${reason})` : "Rescheduled (courier could not deliver)") : s;
/** Short form for pills. */
export const exceptionShort = (reason?: string | null) => (reason ? KIND_LABEL[exceptionKind(reason)] : "Rescheduled");
/** The customer refused the parcel at the door (Bosta: Exception, reason cancellation). */
export const isRefused = (s: { nok_status?: string | null; nok_location?: string | null }) => isException(s.nok_status) && exceptionKind(s.nok_location) === "refused";
