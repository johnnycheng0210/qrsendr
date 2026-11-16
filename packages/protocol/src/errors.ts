/** Raised when a peer sends something that violates the transfer protocol. */
export class ProtocolError extends Error {
  override name = "ProtocolError";
}

/** Raised when an in-flight operation is abandoned because the channel went away. */
export class ChannelClosedError extends Error {
  override name = "ChannelClosedError";
  constructor(message = "data channel closed") {
    super(message);
  }
}
