import { GoogleGenAI } from '@google/genai';

let isPatched = false;

/**
 * Patches @google/genai's ApiClient.prototype.processStreamResponse to make SSE streaming
 * immune to trailing delimiter artifacts, premature stream closure without double newline,
 * and proxy 'data: [DONE]' completion markers.
 */
export function ensureGenAiStreamPatched(): void {
  if (isPatched) return;
  try {
    const dummy = new GoogleGenAI({ apiKey: 'patch_init_key' });
    const proto = Object.getPrototypeOf((dummy as unknown as Record<string, unknown>).apiClient);
    if (!proto || typeof proto.processStreamResponse !== 'function') {
      return;
    }

    const originalProcessStreamResponse = proto.processStreamResponse;

    proto.processStreamResponse = async function* (response: Response) {
      if (!response || !response.body) {
        return;
      }

      const originalReader = response.body.getReader();
      const encoder = new TextEncoder();
      const decoder = new TextDecoder('utf-8', { fatal: false });
      let trailingBuffer = '';
      let pendingTail = '';

      const normalizeDoneMarkers = (chunkText: string): string => {
        return chunkText.replace(/data:\s*\[DONE\]/g, ': done');
      };

      const sanitizedStream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            const { done, value } = await originalReader.read();
            if (done) {
              const decodedFinal = decoder.decode();
              const combinedFinal = normalizeDoneMarkers(pendingTail + decodedFinal);
              pendingTail = '';
              trailingBuffer += combinedFinal;
              if (combinedFinal.length > 0) {
                controller.enqueue(encoder.encode(combinedFinal));
              }
              const trimmed = trailingBuffer.trim();
              // If there's an unflushed SSE line (e.g., data: {...}\n), appending double newlines
              // allows @google/genai to parse the final chunk instead of throwing 'Incomplete JSON segment at the end'
              if (trimmed.length > 0 && !trailingBuffer.endsWith('\n\n') && !trailingBuffer.endsWith('\r\n\r\n')) {
                controller.enqueue(encoder.encode('\n\n'));
              }
              controller.close();
              return;
            }

            const text = decoder.decode(value, { stream: true });
            const combined = normalizeDoneMarkers(pendingTail + text);

            // Hold back a small suffix when it could contain the start of a split `data: [DONE]` marker.
            const maxHold = 16;
            const tailStart = Math.max(0, combined.length - maxHold);
            const candidateTail = combined.slice(tailStart);
            const maybeSplit = candidateTail.includes('data:') || candidateTail.includes('[D') || candidateTail.endsWith('data');
            if (maybeSplit && combined.length > 0) {
              const emitPart = combined.slice(0, tailStart);
              pendingTail = candidateTail;
              if (emitPart.length > 0) {
                trailingBuffer += emitPart;
                controller.enqueue(encoder.encode(emitPart));
              }
              // Pull next chunk immediately so the stream does not stall waiting for downstream.
              return;
            }

            pendingTail = '';
            trailingBuffer += combined;
            if (combined.length > 0) {
              controller.enqueue(encoder.encode(combined));
            }
          } catch (readErr) {
            controller.error(readErr);
          }
        },
        cancel(reason) {
          return originalReader.cancel(reason);
        }
      });

      const sanitizedResponse = new Response(sanitizedStream, {
        headers: response.headers,
        status: response.status,
        statusText: response.statusText
      });

      try {
        for await (const chunk of originalProcessStreamResponse.call(this, sanitizedResponse)) {
          yield chunk;
        }
      } catch (streamErr: unknown) {
        const errMsg = streamErr instanceof Error ? streamErr.message : String(streamErr);
        if (errMsg.includes('Incomplete JSON segment at the end')) {
          console.warn('[GenAI Stream Patch] Handled and gracefully completed trailing Incomplete JSON segment in SSE stream.');
          return;
        }
        throw streamErr;
      }
    };

    isPatched = true;
  } catch (patchErr) {
    console.warn('[GenAI Stream Patch] Could not apply stream patch:', patchErr);
  }
}
