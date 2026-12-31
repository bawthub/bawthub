import { Link } from "react-router-dom";
import { AWAY_PAGE } from "@/lib/awayAccess";

/** Beside an address that only opens on the home network: the card for using it elsewhere. */
export default function AwayFromHomeLink() {
  return (
    <Link className="inline-flex min-h-11 w-fit items-center text-caption text-sky-300 hover:underline" to={AWAY_PAGE}>
      Use it away from home →
    </Link>
  );
}
