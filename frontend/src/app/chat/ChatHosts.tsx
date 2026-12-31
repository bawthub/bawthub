"use client";

import ComputerAccessHost from "@/app/computerAccess/ComputerAccessHost";
import ChatActionPopups from "./ChatActionPopups";
import DirectReplyPopups from "./directMessage/DirectReplyPopups";
import GlobalApprovalModal from "./GlobalApprovalModal";
import HeldSendHost from "./stream/HeldSendHost";

/** The parts of chat that work on every page. The app layout mounts this once, inside ChatStreamProvider. */
export default function ChatHosts() {
  return (
    <>
      {/* TASK-305: the Approve/Deny popup, opened from the notification bell. */}
      <GlobalApprovalModal />
      {/* TASK-4785: lets bots use the computer, from any page or a bot's first request. */}
      <ComputerAccessHost />
      {/* TASK-3548: /msg replies shown where the user is. */}
      <DirectReplyPopups />
      {/* TASK-4198: messages held while the server was down send from any page. */}
      <HeldSendHost />
      <ChatActionPopups />
    </>
  );
}
