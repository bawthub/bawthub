/** Who runs the free address and what it makes public. The full list is in docs/INSTALL.md. */
export default function AddressServiceNote() {
  return (
    <>
      The free address comes from a BawtHub service that runs on Cloudflare. Anyone can look up the name and this
      computer&apos;s network address. Your chats don&apos;t go through it.{" "}
      <a
        href="https://github.com/bawthub/bawthub/blob/main/docs/INSTALL.md#the-free-https-address"
        target="_blank"
        rel="noreferrer"
        className="text-sky-300 hover:underline"
      >
        What it sees and how to stop
      </a>
    </>
  );
}
