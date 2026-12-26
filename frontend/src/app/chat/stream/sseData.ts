/** Splits a server-sent stream into its `data:` payloads, holding a half-received line for the next chunk. */
export function createSseDataReader(): (bytes: Uint8Array) => string[] {
  const decoder = new TextDecoder();
  let rest = "";
  return (bytes) => {
    const lines = (rest + decoder.decode(bytes, { stream: true })).split("\n");
    rest = lines.pop() || "";
    return lines.map((line) => line.trim()).filter((line) => line.startsWith("data: ")).map((line) => line.slice(6));
  };
}
