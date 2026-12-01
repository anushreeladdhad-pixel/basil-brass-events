import type { DietaryItem } from "@/lib/rules/types";
import { sortLabels } from "@/lib/rules/dietary";

/** Exact templates from PRD §6. Plain text only. */

export interface Mail {
  subject: string;
  body: string;
}

interface Base {
  event_id: string;
  event_name: string;
}
interface ToGuest extends Base {
  name: string;
  close_time: string; // formatted by formatIst()
}

const SIG = "— Basil & Brass Events";
const hello = (name: string) => `Hello ${name.trim() || "there"},`;
const subj = (event_id: string, rest: string) => `[${event_id}] ${rest}`;

export function invite(c: ToGuest & { replaces?: boolean }): Mail {
  const replaces = c.replaces ? "(This replaces our earlier invitation. Please reply again.)\n" : "";
  return {
    subject: subj(c.event_id, `Invitation: ${c.event_name} — please RSVP`),
    body: `${hello(c.name)}

You are invited to ${c.event_name}.
${replaces}
Please reply to this email and tell us:
1. Are you coming? (yes / no)
2. Are you bringing anyone? If yes, how many people?
3. Any dietary requirements for you or your guests? (for example vegetarian, vegan, jain, gluten-free, nut allergy)

Example reply: "Yes, I'm coming with my wife. We are both vegetarian."

Please reply by ${c.close_time}.
If you would rather not receive emails about this event, reply "unsubscribe".

${SIG}`,
  };
}

export function reminder(c: ToGuest & { n: 1 | 2 }): Mail {
  const last = c.n === 2;
  return {
    subject: subj(c.event_id, `${last ? "Final reminder" : "Reminder"}: please RSVP for ${c.event_name}`),
    body: `${hello(c.name)}

${last ? `This is our last reminder about ${c.event_name}.` : `We have not heard from you yet about ${c.event_name}.`}

Please reply with: are you coming, how many people are in your group (including you), and any dietary requirements.

RSVPs close at ${c.close_time}.${last ? " If we do not hear from you, we will not be able to count you in." : ""}
To stop emails about this event, reply "unsubscribe".

${SIG}`,
  };
}

export const snippet = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 200);

export function clarification(c: ToGuest & { reply_snippet: string }): Mail {
  return {
    subject: subj(c.event_id, "Quick question about your RSVP"),
    body: `${hello(c.name)}

Thanks for your reply to ${c.event_name}. We were not sure we understood it:

"${snippet(c.reply_snippet)}"

Could you reply with a clear answer to these three questions?
1. Are you coming? (yes / no)
2. How many people in total, including you?
3. Any dietary requirements?

If we cannot tell from your next reply, we will have to mark you as not attending.
RSVPs close at ${c.close_time}.

${SIG}`,
  };
}

export function dietaryLine(items: DietaryItem[]): string {
  if (!items.length) return "none";
  const by = new Map(items.map((d) => [d.label, d.count]));
  return sortLabels([...by.keys()]).map((l) => `${l}: ${by.get(l)}`).join(", ");
}

export function ackAttending(c: ToGuest & { party_size: number; dietary: DietaryItem[] }): Mail {
  const detail = c.party_size === 1 ? "you only" : `you + ${c.party_size - 1}`;
  return {
    subject: subj(c.event_id, `RSVP received — ${c.event_name}`),
    body: `${hello(c.name)}

Thank you. Here is what we have recorded for ${c.event_name}:

- Party size: ${c.party_size} (${detail})
- Dietary requirements: ${dietaryLine(c.dietary)}

Seats are allocated when RSVPs close at ${c.close_time}. We will only email you again if seating changes.
To change your reply, just reply to this email before then.

${SIG}`,
  };
}

export function ackDecline(c: Omit<ToGuest, "close_time">): Mail {
  return {
    subject: subj(c.event_id, "Thanks for letting us know"),
    body: `${hello(c.name)}

Thank you for letting us know you cannot make it to ${c.event_name}. We have noted your reply and will not email you again about this event.

${SIG}`,
  };
}

export function markedNotAttending(c: ToGuest): Mail {
  return {
    subject: subj(c.event_id, "We have marked you as not attending"),
    body: `${hello(c.name)}

We still could not tell from your reply whether you are coming to ${c.event_name}, so we have marked you as not attending.

If this is wrong, reply with a clear "yes" or "no" (and how many people) before ${c.close_time}.

${SIG}`,
  };
}

export function waitlist(c: Omit<ToGuest, "close_time"> & { capacity: number; n: number }): Mail {
  return {
    subject: subj(c.event_id, `You are on the waitlist for ${c.event_name}`),
    body: `${hello(c.name)}

Thank you for your RSVP to ${c.event_name}. The venue is full (capacity ${c.capacity}), and we could not seat your group of ${c.n}.

You are on the WAITLIST. This is not a confirmed seat. The host may contact you if a seat becomes available.

${SIG}`,
  };
}

export function optoutConfirmation(c: Omit<ToGuest, "close_time">): Mail {
  return {
    subject: subj(c.event_id, "You have been unsubscribed"),
    body: `${hello(c.name)}

We have removed you from emails about ${c.event_name}, as you asked. This is the last email you will receive about this event, and you are not counted in the headcount.

${SIG}`,
  };
}

export type LateStatus =
  | { status: "ATTENDING"; n: number }
  | { status: "WAITLISTED" }
  | { status: "DECLINED" }
  | { status: "NO_REPLY" };

export function closedNotice(c: ToGuest & { final: LateStatus }): Mail {
  const f = c.final;
  const line =
    f.status === "ATTENDING"
      ? `ATTENDING (party of ${f.n})`
      : f.status === "WAITLISTED"
        ? "WAITLISTED (not a confirmed seat)"
        : f.status === "DECLINED"
          ? "NOT ATTENDING"
          : "NO REPLY RECEIVED (no seat reserved)";
  return {
    subject: subj(c.event_id, `RSVPs for ${c.event_name} are closed`),
    body: `${hello(c.name)}

Thank you for your reply. RSVPs for ${c.event_name} closed at ${c.close_time}, so your message could not change the final headcount.

Your recorded status: ${line}

If you need to discuss this, please contact the host directly.

${SIG}`,
  };
}

export function escalation(c: {
  event_id: string;
  event_name: string;
  guest_id: string;
  guest_name: string;
  guest_email: string;
  invited_at: string;
  reminder_count: number;
  close_time: string;
  bounced: boolean;
}): Mail {
  return {
    subject: subj(c.event_id, `ESCALATION [${c.guest_id}]`),
    body: `VIP guest has not replied.

Event: ${c.event_name} (${c.event_id})
Guest: ${c.guest_id} — ${c.guest_name} <${c.guest_email}>
Invite sent: ${c.invited_at}
Reminders sent: ${c.reminder_count} of 2
${c.bounced ? "Note: our email to this guest bounced.\n" : ""}The RSVP window closed at ${c.close_time}. This guest is NOT counted in the headcount (status NO_REPLY).
Please contact them directly if you want to hold a seat; the final headcount will follow shortly.`,
  };
}

/** Body is exactly the §5.7 report, nothing else. */
export function finalHeadcount(c: { event_id: string; report: string }): Mail {
  return { subject: subj(c.event_id, "Final headcount"), body: c.report };
}

export function uploadError(c: { event_id?: string; event_name?: string; errors: string[] }): Mail {
  const list = c.errors.map((e, i) => `${i + 1}. ${e}`).join("\n");
  return {
    subject: subj(c.event_id || "NO-EVENT-ID", "Upload error"),
    body: `We could not process the file you uploaded for ${c.event_name || "your event"}. Nothing has been sent to any guest.

Problems found (${c.errors.length}):
${list}

Please fix these and upload the file again.`,
  };
}

export function eventReplaced(c: { event_id: string; old_event_name: string; close_time: string; dashboard_url: string }): Mail {
  return {
    subject: subj(c.event_id, "Event replaced"),
    body: `The active event ${c.event_id} (${c.old_event_name}) has been replaced by a new upload.

The earlier run has been stopped: no further reminders will be sent for it and no headcount will be produced for it. Guests on the new list will receive a fresh invitation, and everyone must reply again.
New RSVP window closes at ${c.close_time} (set when the first new invite is sent).
Dashboard: ${c.dashboard_url}`,
  };
}
