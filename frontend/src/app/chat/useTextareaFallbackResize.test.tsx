import '@/lib/testing/dom';
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { useTextareaFallbackResize } from './useTextareaFallbackResize';

function Editor() {
  const ref = useRef<HTMLTextAreaElement>(null);
  useTextareaFallbackResize(ref);
  return <textarea ref={ref} defaultValue={'first\n\nx'} />;
}

test('native deletion cannot collapse the field mid-edit and releases sizing even if canceled', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const css = Object.getOwnPropertyDescriptor(globalThis, 'CSS');
  Object.defineProperty(globalThis, 'CSS', { configurable: true, value: { supports: () => true } });
  try {
    act(() => root.render(<Editor />));
    const box = host.querySelector('textarea')!;
    Object.defineProperty(box, 'offsetHeight', { value: 82 });
    const before = (inputType: string) => box.dispatchEvent(new window.InputEvent('beforeinput', { inputType }));
    before('insertText');
    assert.equal(box.style.height, '');
    for (const type of ['deleteContentBackward', 'deleteWordBackward']) {
      before(type);
      assert.equal(box.style.height, '82px');
      box.dispatchEvent(new window.InputEvent('input', { inputType: type }));
      assert.equal(box.style.height, '');
    }
    before('deleteContentBackward'); // no input follows a canceled edit
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(box.style.height, '');
  } finally {
    act(() => root.unmount());
    if (css) Object.defineProperty(globalThis, 'CSS', css);
    else Reflect.deleteProperty(globalThis, 'CSS');
  }
});
