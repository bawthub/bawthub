/** A textarea for tests: a value, a selection that behaves like the browser's, and the user's hands. */
export class FakeField extends EventTarget {
  disabled = false;
  readOnly = false;
  isConnected = true;
  selectionDirection = "none";
  selectionStart: number;
  selectionEnd: number;
  constructor(private text = "") {
    super();
    this.selectionStart = this.selectionEnd = text.length;
  }
  get value() { return this.text; }
  /** Setting it from code moves the caret to the end. */
  set value(text: string) {
    this.text = text;
    this.selectionStart = this.selectionEnd = text.length;
  }
  setSelectionRange(start: number, end: number) {
    this.selectionStart = start;
    this.selectionEnd = end;
  }
  setRangeText(text: string, start: number, end: number, mode = "preserve") {
    if (mode !== "preserve") throw new Error("only preserve is faked");
    const grown = text.length - (end - start);
    this.text = this.text.slice(0, start) + text + this.text.slice(end);
    const { selectionStart: a, selectionEnd: b } = this;
    this.setSelectionRange(a > end ? a + grown : a > start ? start : a, b > end ? b + grown : b > start ? start + text.length : b);
  }
  /** The user replaces the first [what] with [text] (deletes it by default). */
  edit(what: string, text = "") {
    const at = this.text.indexOf(what);
    if (at < 0) throw new Error(`"${what}" is not in "${this.text}"`);
    this.text = this.text.slice(0, at) + text + this.text.slice(at + what.length);
    this.setSelectionRange(at + text.length, at + text.length);
    this.dispatchEvent(new Event("input"));
  }
  /** The user types at the caret. */
  type(text: string) {
    const at = this.selectionEnd;
    this.text = this.text.slice(0, at) + text + this.text.slice(at);
    this.setSelectionRange(at + text.length, at + text.length);
    this.dispatchEvent(new Event("input"));
  }
  backspace() {
    this.dispatchEvent(new Event("beforeinput"));
    const at = this.selectionEnd;
    if (at === 0) return;
    this.text = this.text.slice(0, at - 1) + this.text.slice(at);
    this.setSelectionRange(at - 1, at - 1);
    this.dispatchEvent(new Event("input"));
  }
  get asField() { return this as unknown as HTMLTextAreaElement; }
}
