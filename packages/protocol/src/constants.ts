/** Default payload bytes per binary chunk (64 KiB). */
export const DEFAULT_CHUNK_SIZE = 64 * 1024;

/** Bytes of the `[fileId u32][chunkIndex u32]` header that prefixes every chunk. */
export const CHUNK_HEADER_BYTES = 8;

/** Pause sending once the data channel has more than this many bytes queued. */
export const BUFFER_HIGH_WATER = 4 * 1024 * 1024;

/** Resume sending when `bufferedamountlow` fires at this threshold. */
export const BUFFER_LOW_WATER = 1 * 1024 * 1024;

/**
 * The sender reads files in blocks of this many bytes (a multiple of the chunk
 * size), so a 64 KiB chunk doesn't cost one `File.slice().arrayBuffer()` call each.
 */
export const DEFAULT_READ_BLOCK_SIZE = 1024 * 1024;

/** The receiver coalesces chunks into writes of roughly this size. */
export const DEFAULT_WRITE_BATCH_SIZE = 1024 * 1024;

/** Upper bound on files per manifest; protects the receiver from silly input. */
export const MAX_FILES_PER_TRANSFER = 10_000;

/** Upper bound on a file name's length in a manifest. */
export const MAX_FILE_NAME_LENGTH = 1024;

/** Largest index representable in the u32 header fields. */
export const MAX_U32 = 0xffff_ffff;
