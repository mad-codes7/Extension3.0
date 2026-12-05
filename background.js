/**
 * Auto NetAcad - Background Service Worker
 * Handles Gemini and Groq API requests and tab reload on install.
 */

chrome.runtime.onInstalled.addListener(() => {
    chrome.tabs.query({ url: '*://*.netacad.com/*' }, (tabs) => {
        tabs.forEach((tab) => {
            if (tab.id !== undefined) {
                chrome.tabs.reload(tab.id);
            }
        });
    });
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.action !== 'aiGenerate' && message?.action !== 'geminiGenerate') return false;

    const provider = message.provider || 'gemini';
    const handler = provider === 'groq' ? generateWithGroq : generateWithGemini;

    handler(message)
        .then((text) => sendResponse({ ok: true, text }))
        .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
});

async function generateWithGemini({ apiKey, model, prompt, responseMimeType }) {
    if (!apiKey) throw new Error('Gemini API key is missing.');
    if (!/^[A-Za-z0-9._-]+$/.test(model || '')) throw new Error('Invalid Gemini model name.');
    if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('Gemini prompt is empty.');

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 45000);
    let response;

    try {
        response = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
            {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-goog-api-key': apiKey,
                },
                body: JSON.stringify({
                    contents: [{ parts: [{ text: prompt }] }],
                    generationConfig: {
                        temperature: 0.1,
                        responseMimeType: responseMimeType || 'application/json',
                    },
                }),
                signal: controller.signal,
            }
        );
    } catch (error) {
        if (error?.name === 'AbortError') throw new Error('Gemini request timed out.');
        throw new Error(`Could not reach Gemini: ${error.message}`);
    } finally {
        clearTimeout(timeout);
    }

    const body = await response.text();
    let data = null;
    try {
        data = JSON.parse(body);
    } catch (_) {
        /* handled below */
    }

    if (!response.ok) {
        throw new Error(data?.error?.message || `Gemini API request failed (HTTP ${response.status}).`);
    }

    const text = data?.candidates?.[0]?.content?.parts?.map((part) => part.text || '').join('').trim();
    if (!text) throw new Error('Gemini returned no answer content.');
    return text;
}

async function generateWithGroq({ apiKey, model, prompt }) {
    if (!apiKey) throw new Error('Groq API key is missing.');
    if (!/^[A-Za-z0-9._/-]+$/.test(model || '')) throw new Error('Invalid Groq model name.');
    if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('Groq prompt is empty.');

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 45000);
    let response;

    try {
        response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${apiKey}`,
            },
            body: JSON.stringify({
                model,
                messages: [
                    {
                        role: 'system',
                        content: 'Respond with ONLY a valid JSON array of objects, with no markdown fences or extra text.',
                    },
                    { role: 'user', content: prompt },
                ],
                temperature: 0.1,
            }),
            signal: controller.signal,
        });
    } catch (error) {
        if (error?.name === 'AbortError') throw new Error('Groq request timed out.');
        throw new Error(`Could not reach Groq: ${error.message}`);
    } finally {
        clearTimeout(timeout);
    }

    const body = await response.text();
    let data = null;
    try {
        data = JSON.parse(body);
    } catch (_) {
        /* handled below */
    }

    if (!response.ok) {
        throw new Error(data?.error?.message || `Groq API request failed (HTTP ${response.status}).`);
    }

    const text = data?.choices?.[0]?.message?.content?.trim();
    if (!text) throw new Error('Groq returned no answer content.');
    return text;
}
