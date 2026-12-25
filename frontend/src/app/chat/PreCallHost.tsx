import { useLocation } from "react-router-dom";
import dynamic from "@/lib/lazyImport";
import { useRouter } from "@/lib/routing";
import { LoadingPopup } from "@/lib/ui/LoadingPopup";
import { preCallBotOf } from "../_components/chatModes";
import { DESKTOP_AVATAR } from "../avatar/desktopMode";
import { useAvatarPreCall } from "./preCall";

// The avatar window is see-through: dimming it would draw a box on the desktop.
const OVERLAY = DESKTOP_AVATAR ? "" : "bg-black/40";

const PreCallView = dynamic(() => import("./PreCallView"), {
  preload: true,
  loading: ({ onClose, overlayClassName }) => <LoadingPopup label="call" onClose={onClose} overlayClassName={overlayClassName} />,
});

/** Opens the pre-call view when the URL (or the avatar window's call button) asks for it. */
export default function PreCallHost() {
  const location = useLocation();
  const router = useRouter();
  const avatarBot = useAvatarPreCall((s) => s.bot);
  const slug = DESKTOP_AVATAR ? avatarBot : preCallBotOf(location.pathname, location.search);
  if (!slug) return null;
  const close = () => {
    if (DESKTOP_AVATAR) useAvatarPreCall.setState({ bot: null });
    else router.replace(`/chat/${encodeURIComponent(slug)}`);
  };
  return <PreCallView slug={slug} onClose={close} overlayClassName={OVERLAY} />;
}
