import { ExternalLink } from "lucide-react";

const heading = "font-medium text-white/90";
const list = "list-decimal space-y-2 pl-5";

function Outside({ href, children }: { href: string; children: string }) {
  return <a className="inline-flex min-h-11 items-center gap-2 text-cyan-200 underline" href={href} target="_blank" rel="noreferrer">
    {children}<ExternalLink className="h-4 w-4 shrink-0" aria-hidden />
  </a>;
}

/**
 * Where to find a calendar's private link. The names in quotes are the ones on
 * Google's and Microsoft's own screens (checked December 2026). The steps never
 * use Google's public address: that one needs the calendar made public.
 */
export default function CalendarLinkSteps() {
  return <div className="min-w-0 space-y-2 rounded-lg border border-white/10 p-3 text-body leading-6 text-white/75">
    <p className={heading}>Where to find the link in Google Calendar</p>
    <p>You need a computer for this. The Google Calendar phone app doesn&apos;t show the link. Your calendar stays private.</p>
    <Outside href="https://calendar.google.com/calendar/r/settings">Open Google Calendar settings</Outside>
    <ol className={list}>
      <li>Open the settings page above and sign in if Google asks. You can also get there from Google Calendar: click the gear at the top right, then &ldquo;Settings&rdquo;.</li>
      <li>On the left, under &ldquo;Settings for my calendars&rdquo;, click the name of the calendar you want.</li>
      <li>Click &ldquo;Integrate calendar&rdquo;, or scroll down to it.</li>
      <li>Find &ldquo;Secret address in iCal format&rdquo;. The address shows as dots, so click the copy button beside it. Don&apos;t use the public address above it.</li>
      <li>Come back here, paste it in the box below and press &ldquo;Save and test&rdquo;.</li>
    </ol>
    <p>Don&apos;t see a secret address? Work and school accounts can have it turned off. Ask whoever manages the account.</p>
    <Outside href="https://support.google.com/calendar/answer/37648">Google&apos;s guide</Outside>
    <p className={heading}>In Outlook on the web</p>
    <p>Outlook calls this publishing. It makes a link that only works for people who have it, and &ldquo;Unpublish&rdquo; turns it off.</p>
    <ol className={list}>
      <li>On a computer, open Outlook in your browser and click the gear at the top right.</li>
      <li>Click &ldquo;Calendar&rdquo;, then &ldquo;Shared calendars&rdquo;.</li>
      <li>Under &ldquo;Publish a calendar&rdquo;, pick your calendar and &ldquo;Can view all details&rdquo;, then click &ldquo;Publish&rdquo;.</li>
      <li>Copy the ICS link, not the HTML one, and paste it in the box below.</li>
    </ol>
  </div>;
}
