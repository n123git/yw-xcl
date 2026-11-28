export type Encoder = (value: string) => Uint8Array;
export type Decoder = (bytes: Uint8Array) => string;

export type EncoderLike = string | Encoder | { encode(value: string): Uint8Array };
export type DecoderLike = string | Decoder | { decode(bytes: Uint8Array): string };

export const resolveEncoder: (encoding: EncoderLike) => Encoder;
export const resolveDecoder: (encoding: DecoderLike) => Decoder;
