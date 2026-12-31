// Count bytes before decoding, including requests with no Content-Length.
export async function boundedText(
	request: Request | Response,
	limit: number,
): Promise<string | null> {
	if (Number(request.headers.get("content-length")) > limit) {
		await request.body?.cancel();
		return null;
	}
	const reader: ReadableStreamDefaultReader<Uint8Array> | undefined = request.body?.getReader();
	if (!reader) {
		return "";
	}
	const decoder = new TextDecoder();
	let text = "";
	let size = 0;
	try {
		while (true) {
			const chunk = await reader.read();
			if (chunk.done) {
				return text + decoder.decode();
			}
			size += chunk.value.byteLength;
			if (size > limit) {
				await reader.cancel();
				return null;
			}
			text += decoder.decode(chunk.value, { stream: true });
		}
	} finally {
		reader.releaseLock();
	}
}
