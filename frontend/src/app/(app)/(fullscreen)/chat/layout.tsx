/**
 * Chat routes. The chats themselves belong to the app shell
 * (WorkspaceSplitLayout), which keeps each one mounted across navigation and
 * any change to the split (TASK-4056). What renders here is only the page's own
 * content: the conversation list, or a notice that there is no chat to show.
 */
export default function ChatLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <div className="relative h-full min-h-0">{children}</div>;
}
