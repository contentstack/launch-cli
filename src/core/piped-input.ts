export async function readPipedInput(
  stream: AsyncIterable<unknown> = process.stdin,
  onFirstChunk?: () => void,
): Promise<string> {
  let text = '';
  let first = true;

  for await (const chunk of stream) {
    if (first) {
      first = false;
      onFirstChunk?.();
    }

    text += String(chunk);
  }

  return text;
}
