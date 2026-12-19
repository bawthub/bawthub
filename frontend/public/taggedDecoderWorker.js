/* TASK-3492: one Ogg/Opus decoder per voice socket, with every decoded frame
 * tagged by the decode call that produced it. The output arbiter feeds each
 * socket's pages in arrival order and uses the tag to play only the turn at
 * the head; dropped turns are decoded under a null tag so the stream stays
 * continuous. Each decode call ends with an {tag, ack} message. Wraps the stock decoder (decoderWorker.min.js). */
importScripts("/decoderWorker.min.js");
var decoder = null;
var tag = null;
var post = self.postMessage.bind(self);
self.postMessage = function (buffers, transfer) {
  if (!buffers) return;
  post({ tag: tag, frame: buffers[0] }, transfer);
};
self.onmessage = function (e) {
  var data = e.data || {};
  Module.mainReady.then(function () {
    if (data.command === "init") decoder = new Module.OggOpusDecoder(data, Module);
    else if (data.command === "decode" && decoder) {
      tag = data.tag;
      decoder.decode(data.pages);
      // Every frame of this page has been posted; acknowledge the page so the
      // arbiter retires a turn only after its last PCM reached the output.
      post({ tag: data.tag, ack: true });
    }
  });
};
