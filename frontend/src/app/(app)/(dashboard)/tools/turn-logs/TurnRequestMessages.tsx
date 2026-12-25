import { RawRow, RawSection, RawText } from "./RawRow";
import { messagePreview, type TurnLogMessage } from "./turnLogMessages";

export default function TurnRequestMessages({ messages }: { messages: TurnLogMessage[] }) {
  return <RawSection title="Request messages" count={messages.length}>
    {!messages.length ? <p className="mt-2 text-body text-white/70">The request wasn&apos;t saved for this turn.</p>
      : messages.map((message) => <RawRow key={message.number} preview={messagePreview(message)} label={<>
        <strong>{message.number}. {message.role}</strong>
        {message.date && <span> · {message.date}</span>}
        {" "}<span className="inline-block text-caption text-white/65">· {message.content.length.toLocaleString()} characters</span>
      </>}>
        <RawText>{message.content}</RawText>
      </RawRow>)}
  </RawSection>;
}
