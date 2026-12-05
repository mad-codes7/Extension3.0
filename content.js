/**
 * Auto NetAcad v1.0.0 - NetAcad page integration.
 *
 * Supports:
 * 1. Auto-advancing reading/curriculum pages (scroll + next-page traversal).
 * 2. Solving Knowledge Checks, CYU quizzes, and standard MCQs/text inputs via Gemini AI,
 *    including Shadow DOM piercing and paginated Q1/Q2/Q3 navigation.
 */
(function () {
    'use strict';

    const IS_TOP = window === window.top;
    const MSG_SOURCE_FRAME = 'AUTONETACAD_FRAME';
    const MSG_SOURCE_TOP = 'AUTONETACAD_TOP';

    const state = {
        running: false,
        pendingFrames: 0,
    };

    let progressOverlay = null;
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

    // ─── Cross-Frame Overlay & Stop Coordination ──────────────────────────────

    if (IS_TOP) {
        window.addEventListener('message', (event) => {
            if (event.data?.source !== MSG_SOURCE_FRAME) return;
            const { type, message, tone, visible } = event.data;
            if (type === 'SHOW') showOverlay();
            if (type === 'UPDATE') updateOverlayLocal(message, tone);
            if (type === 'STOP_VISIBLE') setStopButtonLocal(Boolean(visible));
            if (type === 'CLICK_NEXT_PAGE') {
                const btn = findNextPageButton();
                if (btn) btn.click();
            }
            if (type === 'FRAME_BUSY') {
                state.pendingFrames++;
            }
            if (type === 'FRAME_IDLE') {
                state.pendingFrames = Math.max(0, state.pendingFrames - 1);
            }
        });
    } else {
        window.addEventListener('message', (event) => {
            if (event.data?.source !== MSG_SOURCE_TOP) return;
            if (event.data.type === 'STOP') {
                state.running = false;
            }
            if (event.data.type === 'SCROLL_PAGE') {
                state.running = true;
                window.top.postMessage({ source: MSG_SOURCE_FRAME, type: 'FRAME_BUSY' }, '*');
                stepScrollAndCompleteMedia(event.data.durationMs || 4000).finally(() => {
                    state.running = false;
                    window.top.postMessage({ source: MSG_SOURCE_FRAME, type: 'FRAME_IDLE' }, '*');
                });
            }
        });
    }

    function broadcastToFrames(payload) {
        for (let i = 0; i < window.frames.length; i++) {
            try {
                window.frames[i].postMessage({ source: MSG_SOURCE_TOP, ...payload }, '*');
            } catch (_) {
                /* ignore cross-origin frames */
            }
        }
    }

    function broadcastStopToFrames() {
        state.running = false;
        broadcastToFrames({ type: 'STOP' });
    }

    function uiShow() {
        if (IS_TOP) showOverlay();
        else window.top.postMessage({ source: MSG_SOURCE_FRAME, type: 'SHOW' }, '*');
    }

    function uiUpdate(message, tone = 'info') {
        console.log('[AutoNetAcad]', message);
        if (IS_TOP) updateOverlayLocal(message, tone);
        else window.top.postMessage({ source: MSG_SOURCE_FRAME, type: 'UPDATE', message, tone }, '*');
    }

    function uiSetStop(visible) {
        if (IS_TOP) setStopButtonLocal(visible);
        else window.top.postMessage({ source: MSG_SOURCE_FRAME, type: 'STOP_VISIBLE', visible }, '*');
    }

    // ─── Shadow DOM Helpers ───────────────────────────────────────────────────

    function querySelectorAllDeep(selector, root = document) {
        const results = [];
        const seen = new Set();

        function walk(node) {
            if (!node) return;
            if (node.querySelectorAll) {
                try {
                    node.querySelectorAll(selector).forEach((el) => {
                        if (!seen.has(el)) {
                            seen.add(el);
                            results.push(el);
                        }
                    });
                } catch (_) {
                    /* invalid selector in context */
                }
            }
            const children = node.querySelectorAll ? node.querySelectorAll('*') : [];
            for (const child of children) {
                if (child.shadowRoot) {
                    walk(child.shadowRoot);
                }
            }
        }

        walk(root);
        return results;
    }

    function isVisible(el) {
        if (!el) return false;
        const style = window.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
            return false;
        }
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
    }

    function isInViewport(el) {
        if (!isVisible(el)) return false;
        const rect = el.getBoundingClientRect();
        const centerX = rect.left + rect.width / 2;
        return centerX > 0 && centerX < window.innerWidth && rect.bottom > 0 && rect.top < window.innerHeight;
    }

    function isDisabled(el) {
        if (!el) return true;
        return Boolean(
            el.disabled ||
            el.getAttribute('aria-disabled') === 'true' ||
            el.classList.contains('disabled') ||
            el.classList.contains('is-disabled')
        );
    }

    function cleanText(text) {
        return String(text || '').replace(/\s+/g, ' ').trim();
    }

    function getDeepText(root = document.body) {
        if (!root) return '';
        let out = '';
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
        let node = root;
        while (node) {
            if (node.nodeType === Node.TEXT_NODE) {
                out += ' ' + node.textContent;
            } else if (node.shadowRoot) {
                out += ' ' + getDeepText(node.shadowRoot);
            }
            node = walker.nextNode();
        }
        return cleanText(out);
    }

    // ─── Storage Settings ─────────────────────────────────────────────────────

    function getStoredSettings() {
        return new Promise((resolve) => {
            chrome.storage.local.get(
                ['provider', 'apiKey', 'geminiApiKey', 'groqApiKey', 'model', 'geminiModel', 'groqModel', 'autoSubmit', 'readingDelay'],
                (result) => {
                    const provider = result.provider === 'groq' ? 'groq' : 'gemini';
                    const delaySec = parseFloat(result.readingDelay);
                    const apiKey =
                        provider === 'groq'
                            ? result.groqApiKey || ''
                            : result.geminiApiKey || result.apiKey || '';
                    const model =
                        provider === 'groq'
                            ? result.groqModel || 'openai/gpt-oss-120b'
                            : result.geminiModel || result.model || 'gemini-4-hydrogen';

                    resolve({
                        provider,
                        providerLabel: provider === 'groq' ? 'Groq' : 'Gemini',
                        apiKey,
                        model,
                        autoSubmit: result.autoSubmit === true,
                        readingDelayMs: Number.isFinite(delaySec) && delaySec >= 0.5 ? delaySec * 1000 : 7000,
                    });
                }
            );
        });
    }

    // ─── Quiz & Knowledge Check Detection ─────────────────────────────────────

    function isIgnorableOptionText(text) {
        return /^i don['’]t know(\s+the\s+answer)?$/i.test(cleanText(text));
    }

    function findQuizInputs() {
        const inputs = querySelectorAllDeep(
            'input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"], input[type="text"], textarea'
        ).filter((el) => {
            if (!isVisible(el)) return false;
            const id = el.id || '';
            const label = id ? querySelectorAllDeep(`label[for="${CSS.escape(id)}"]`)[0] : el.closest('label');
            const optionText = cleanText(label?.innerText || el.getAttribute('aria-label') || el.parentElement?.innerText || '');
            if (isIgnorableOptionText(optionText)) return false;
            // Ignore search inputs in the sidebar
            if (el.type === 'text' && /search/i.test(el.placeholder || el.getAttribute('aria-label') || '')) {
                return false;
            }
            return true;
        });
        return inputs;
    }

    function findQuestionContainers() {
        const explicitSelectors = [
            '[role="radiogroup"]',
            '.mcq__widget',
            '.question-container',
            '[data-testid*="question"]',
            '[class*="question-card"]',
            '[class*="KnowledgeCheck"]',
        ].join(', ');

        let candidates = querySelectorAllDeep(explicitSelectors).filter((el) => {
            if (!isInViewport(el)) return false;
            return querySelectorAllDeep('input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"]', el).length > 0;
        });

        // Fallback: group visible radio/checkbox inputs by their nearest shared list/form container
        if (!candidates.length) {
            const inputs = findQuizInputs().filter(isInViewport);
            const groups = new Set();
            for (const input of inputs) {
                const group =
                    input.closest('[role="radiogroup"], fieldset, form, [class*="question"], [class*="quiz"], [class*="assessment"]') ||
                    input.parentElement?.parentElement?.parentElement;
                if (group && isInViewport(group)) {
                    groups.add(group);
                }
            }
            candidates = [...groups];
        }

        // Keep innermost containers so nested wrappers don't duplicate questions
        return candidates.filter(
            (el) => !candidates.some((other) => other !== el && el.contains(other))
        );
    }

    function getOptionLabel(input) {
        if (!input) return null;
        const ancestor = input.closest('label');
        if (ancestor) return ancestor;
        if (input.id) {
            const root = input.getRootNode ? input.getRootNode() : document;
            try {
                const byFor = root.querySelector(`label[for="${CSS.escape(input.id)}"]`);
                if (byFor) return byFor;
            } catch (_) {
                /* ignore invalid id */
            }
        }
        return null;
    }

    function extractQuestion(container, index) {
        const rawInputs = querySelectorAllDeep(
            'input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"]',
            container
        ).filter((el) => {
            // Skip [role="radio"]/[role="checkbox"] wrappers that contain a native <input> to avoid duplicates
            if (el.tagName !== 'INPUT' && el.querySelector('input[type="radio"], input[type="checkbox"]')) {
                return false;
            }
            const label = getOptionLabel(el);
            const wrapper =
                label ||
                el.closest('[role="radio"], [role="checkbox"], .mcq__item, [class*="option"], li') ||
                el.parentElement;
            return isVisible(el) || isVisible(label) || isVisible(wrapper);
        });

        const optionEntries = [];
        const seenWrappers = new Set();
        for (const input of rawInputs) {
            const label = getOptionLabel(input);
            const wrapper =
                input.closest('.mcq__item, [class*="option"], li, [role="radio"], [role="checkbox"]') ||
                label ||
                input.parentElement;
            if (wrapper && seenWrappers.has(wrapper)) continue;
            if (wrapper) seenWrappers.add(wrapper);

            const text = cleanText(label?.innerText || wrapper?.innerText || input.getAttribute('aria-label') || '');
            if (isIgnorableOptionText(text)) continue;
            optionEntries.push({
                input,
                wrapper,
                text: text || `Option ${optionEntries.length + 1}`,
            });
        }

        const textInput = !optionEntries.length
            ? container.querySelector('input[type="text"], textarea')
            : null;

        if (!optionEntries.length && (!textInput || !isVisible(textInput))) {
            return null;
        }

        // Extract prompt text while excluding option wrappers and "Question N" headers
        let prompt = '';
        const promptCandidates = container.querySelectorAll(
            '[class*="prompt"], [class*="stem"], [class*="question-text"], .component__body, legend, h2, h3, p'
        );
        const promptParts = [];
        for (const el of promptCandidates) {
            if (!isVisible(el)) continue;
            if (optionEntries.some((opt) => opt.wrapper?.contains(el) || el.contains(opt.wrapper))) continue;
            const t = cleanText(el.innerText);
            if (!t || /^question\s+\d+$/i.test(t) || isIgnorableOptionText(t)) continue;
            if (!promptParts.includes(t)) promptParts.push(t);
        }
        prompt = promptParts.join(' ');

        if (!prompt) {
            const clone = container.cloneNode(true);
            clone.querySelectorAll('input, label, [role="radio"], [role="checkbox"], button').forEach((n) => n.remove());
            prompt = cleanText(clone.innerText).replace(/^question\s+\d+\s*/i, '') || `Question ${index + 1}`;
        }

        return {
            container,
            inputs: optionEntries.map((e) => e.input),
            wrappers: optionEntries.map((e) => e.wrapper),
            textInput,
            question: {
                id: `q${index}`,
                prompt,
                options: optionEntries.map((e) => e.text),
                questionType: optionEntries.length ? 'mcq' : 'text',
                allowMultiple: optionEntries.some(
                    (e) => e.input.type === 'checkbox' || e.input.getAttribute('role') === 'checkbox'
                ),
            },
        };
    }

    function isInputChecked(input, wrapper) {
        if (!input) return false;
        if (typeof input.checked === 'boolean' && input.checked) return true;
        if (input.getAttribute('aria-checked') === 'true') return true;
        const label = getOptionLabel(input);
        const host = input.getRootNode?.()?.host;
        for (const el of [label, wrapper, host]) {
            if (!el) continue;
            if (el.checked === true || el.selected === true) return true;
            if (el.getAttribute?.('aria-checked') === 'true' || el.getAttribute?.('aria-selected') === 'true') return true;
            if (/\b(is-selected|selected|checked)\b/i.test(String(el.className || ''))) return true;
            if (el.querySelector?.('input:checked, [aria-checked="true"]')) return true;
        }
        return false;
    }

    function dispatchClickSequence(target, input) {
        if (!target) return;
        if (typeof target.focus === 'function') {
            try { target.focus({ preventScroll: true }); } catch (_) {}
        }
        target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true, cancelable: true }));
        target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, composed: true, cancelable: true }));
        target.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, composed: true, cancelable: true }));
        target.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, composed: true, cancelable: true }));
        target.click();
        if (input && target !== input) {
            input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
            input.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
        }
    }

    async function clickOptionWithVerification(input, wrapper) {
        if (isInputChecked(input, wrapper)) return true;

        const label = getOptionLabel(input);
        const host = input.getRootNode?.()?.host || null;
        const targets = [
            label,
            input,
            wrapper,
            wrapper?.parentElement,
            host,
        ].filter((el, idx, arr) => el && arr.indexOf(el) === idx);

        for (let attempt = 0; attempt < targets.length; attempt++) {
            dispatchClickSequence(targets[attempt], input);
            await sleep(220);
            if (isInputChecked(input, wrapper)) return true;
        }

        console.warn('[AutoNetAcad] Selection failed for:', {
            tag: input.tagName,
            type: input.type,
            role: input.getAttribute('role'),
            wrapperTag: wrapper?.tagName,
            wrapperClass: wrapper?.className,
            hostTag: host?.tagName,
        });
        return false;
    }

    function setNativeInputValue(input, value) {
        const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value');
        if (descriptor?.set) descriptor.set.call(input, value);
        else input.value = value;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
    }

    // ─── NetAcad Quiz Pagination & Submit Helpers ─────────────────────────────

    function getQuestionPaginationProgress() {
        const text = getDeepText(document.body);
        const match = text.match(/\b(\d+)\s+of\s+(\d+)\s+questions?\b/i);
        if (!match) return null;
        return { current: Number(match[1]), total: Number(match[2]) };
    }

    function findNextQuestionButton(stepIndex = 0) {
        const buttons = querySelectorAllDeep('button, a[role="button"]').filter((el) => isVisible(el) && !isDisabled(el));
        const qPills = buttons.filter((el) => /^Q\d+$/i.test(cleanText(el.innerText)));
        const progress = getQuestionPaginationProgress();

        // 1. If "X of Y Questions" shows we are already on the last question, do not advance further
        if (progress && progress.current >= progress.total) {
            return null;
        }

        // 2. Numbered pills (Q1, Q2, Q3...): pick the next pill if unlocked
        if (progress && qPills[progress.current]) {
            return qPills[progress.current];
        }
        if (!progress && qPills.length > 1) {
            return stepIndex + 1 < qPills.length ? qPills[stepIndex + 1] : null;
        }

        // 3. Explicit next-question label
        const explicit = buttons.find((el) =>
            /next\s*question/i.test(el.getAttribute('aria-label') || el.innerText || '')
        );
        if (explicit) return explicit;

        // 4. Quiz-header '>' arrow (top bar only; never use the outer course-section '>' button)
        const qPillRect = qPills[0]?.getBoundingClientRect();
        const topArrow = buttons.find((el) => {
            const rect = el.getBoundingClientRect();
            const label = el.getAttribute('aria-label') || el.title || '';
            const cls = String(el.className || '');
            const text = cleanText(el.innerText);
            const inTopBar = qPillRect ? Math.abs(rect.top - qPillRect.top) < 30 : rect.top < 260;
            const looksLikeNext =
                /next/i.test(label) ||
                /next/i.test(cls) ||
                text === '>' ||
                text === '›' ||
                (qPillRect && rect.left > window.innerWidth * 0.75 && rect.width < 64 && !/submit/i.test(text));
            return inTopBar && looksLikeNext && rect.width < 64;
        });
        return topArrow || null;
    }

    function findQuizSubmitButton() {
        const buttons = querySelectorAllDeep('button, input[type="submit"]').filter(isVisible);
        return (
            buttons.find((btn) =>
                /^(submit|submit page|check|finish|submit assessment|submit quiz)$/i.test(cleanText(btn.innerText || btn.value))
            ) || null
        );
    }

    async function solveQuizFlow() {
        if (state.running) {
            uiUpdate('Automation is already running.', 'warning');
            return false;
        }

        const settings = await getStoredSettings();
        if (!settings.apiKey) {
            uiUpdate(`Enter your ${settings.providerLabel} API key in the Auto NetAcad popup settings.`, 'warning');
            uiShow();
            return false;
        }

        state.running = true;
        uiShow();
        uiSetStop(true);

        let solvedCount = 0;
        let selectionFailures = 0;
        const maxSteps = 60;
        const seenPrompts = new Set();

        try {
            const ai = new window.AIHelper({
                provider: settings.provider,
                apiKey: settings.apiKey,
                model: settings.model,
            });

            for (let step = 0; step < maxSteps; step++) {
                if (!state.running) {
                    uiUpdate(`Stopped. Solved ${solvedCount} question(s).`, 'warning');
                    return true;
                }

                let containers = findQuestionContainers();
                let allExtracted = containers.map(extractQuestion).filter(Boolean);
                let extracted = allExtracted.filter((item) => !seenPrompts.has(item.question.prompt));

                // After advancing to Q2+, wait up to 3s for fade/slide animations to settle
                if (!extracted.length && step > 0) {
                    for (let w = 0; w < 12; w++) {
                        if (!state.running) break;
                        await sleep(250);
                        containers = findQuestionContainers();
                        allExtracted = containers.map(extractQuestion).filter(Boolean);
                        extracted = allExtracted.filter((item) => !seenPrompts.has(item.question.prompt));
                        if (extracted.length) break;
                    }
                }

                console.log('[AutoNetAcad] Quiz step', step, {
                    containers: containers.length,
                    allExtracted: allExtracted.length,
                    unseen: extracted.length,
                    progress: getQuestionPaginationProgress(),
                });

                if (!extracted.length) {
                    if (step === 0) {
                        uiUpdate('No supported quiz questions found on this view.', 'warning');
                        return false;
                    }
                    break;
                }

                for (const item of extracted) {
                    seenPrompts.add(item.question.prompt);
                }

                const questions = extracted.map((e) => e.question);
                uiUpdate(`Asking ${settings.providerLabel} about ${questions.length} question(s)...`, 'info');

                let answers;
                try {
                    answers = await ai.solveQuestions(JSON.stringify(questions));
                } catch (err) {
                    uiUpdate(`${settings.providerLabel} error: ${err.message}`, 'error');
                    return false;
                }

                for (let i = 0; i < extracted.length; i++) {
                    const { inputs, wrappers, textInput } = extracted[i];
                    const answer = answers[i];
                    if (!answer) {
                        selectionFailures++;
                        continue;
                    }

                    if (inputs.length) {
                        let indices =
                            answer.correctOptionsIndex === undefined
                                ? []
                                : Array.isArray(answer.correctOptionsIndex)
                                  ? answer.correctOptionsIndex
                                  : [answer.correctOptionsIndex];
                        indices = [...new Set(indices.map(Number).filter(Number.isInteger))];
                        if (!indices.length && Array.isArray(answer.correctOptions)) {
                            const opts = extracted[i].question.options.map((o) => cleanText(o).toLowerCase());
                            indices = answer.correctOptions
                                .map((t) => opts.indexOf(cleanText(t).toLowerCase()))
                                .filter((idx) => idx >= 0);
                        }
                        if (!extracted[i].question.allowMultiple) {
                            indices = indices.slice(0, 1);
                        }
                        if (!indices.length) {
                            selectionFailures++;
                        }
                        for (const idx of indices) {
                            if (!inputs[idx] || !(await clickOptionWithVerification(inputs[idx], wrappers[idx]))) {
                                selectionFailures++;
                            }
                        }
                    } else if (textInput && answer.content !== undefined) {
                        setNativeInputValue(textInput, String(answer.content));
                    }
                    solvedCount++;
                }

                await sleep(400);

                const previousPrompt = questions[0]?.prompt;
                let nextQBtn = findNextQuestionButton(step);
                const progress = getQuestionPaginationProgress();
                const hasMoreByProgress = Boolean(progress && progress.current < progress.total);

                // Only click per-question "Check" / "Submit Answer" (NEVER "Submit Page", which ends the whole quiz)
                if (!nextQBtn && hasMoreByProgress && settings.autoSubmit && !selectionFailures) {
                    const perQuestionCheck = querySelectorAllDeep('button, input[type="submit"]')
                        .filter((el) => isVisible(el) && !isDisabled(el))
                        .find((btn) => /^(submit|check|submit answer|check answer)$/i.test(cleanText(btn.innerText || btn.value)));
                    if (perQuestionCheck) {
                        perQuestionCheck.scrollIntoView({ block: 'center', behavior: 'instant' });
                        perQuestionCheck.click();
                        for (let w = 0; w < 10; w++) {
                            await sleep(250);
                            const nextExtracted = findQuestionContainers().map(extractQuestion).filter(Boolean);
                            if (nextExtracted.some((item) => !seenPrompts.has(item.question.prompt))) {
                                nextQBtn = 'ALREADY_ADVANCED';
                                break;
                            }
                            const unlockedBtn = findNextQuestionButton(step);
                            if (unlockedBtn) {
                                nextQBtn = unlockedBtn;
                                break;
                            }
                        }
                    }
                }

                if (nextQBtn === 'ALREADY_ADVANCED') {
                    await sleep(600);
                    continue;
                }

                if (nextQBtn) {
                    uiUpdate(`Solved ${solvedCount} question(s). Advancing to next question...`, 'info');
                    nextQBtn.click();
                    for (let w = 0; w < 15; w++) {
                        await sleep(250);
                        const nextExtracted = findQuestionContainers().map(extractQuestion).filter(Boolean);
                        if (nextExtracted.some((item) => !seenPrompts.has(item.question.prompt))) {
                            break;
                        }
                    }
                    await sleep(600);
                    continue;
                }

                if (hasMoreByProgress && !settings.autoSubmit) {
                    uiUpdate(`Filled question ${progress.current} of ${progress.total}. Click Submit (or enable Auto-submit) to unlock the next question.`, 'success');
                    return true;
                }

                break;
            }

            const submitBtn = findQuizSubmitButton();
            if (settings.autoSubmit && !selectionFailures && submitBtn && !isDisabled(submitBtn)) {
                submitBtn.click();
                await sleep(600);

                // Handle NetAcad "Submit My Assessment" confirmation screen if it appears
                const confirmCheckbox = querySelectorAllDeep('input[type="checkbox"]').find((cb) => {
                    const lbl = getOptionLabel(cb) || cb.parentElement;
                    return isVisible(cb) && /confirm/i.test(cleanText(lbl?.innerText || cb.getAttribute('aria-label') || ''));
                });
                if (confirmCheckbox && !confirmCheckbox.checked) {
                    dispatchClickSequence(confirmCheckbox, confirmCheckbox);
                    await sleep(300);
                }
                const finalSubmit = findQuizSubmitButton();
                if (finalSubmit && finalSubmit !== submitBtn && !isDisabled(finalSubmit)) {
                    finalSubmit.click();
                }

                uiUpdate(`Solved ${solvedCount} question(s) and submitted!`, 'success');
            } else if (selectionFailures) {
                uiUpdate(
                    `Solved ${solvedCount} question(s), but ${selectionFailures} selection(s) could not be verified. Review and submit manually.`,
                    'warning'
                );
            } else {
                uiUpdate(`Filled ${solvedCount} question(s). Review your answers and click Submit.`, 'success');
            }
            return true;
        } finally {
            state.running = false;
            uiSetStop(false);
        }
    }

    // ─── Auto-Advance Reading Pages ───────────────────────────────────────────

    function findNextPageButton() {
        const candidates = querySelectorAllDeep('button, a').filter((el) => isVisible(el) && !isDisabled(el));

        // 1. Explicit aria-label / title / data-testid for next page
        const explicit = candidates.find((el) => {
            const label = [
                el.getAttribute('aria-label'),
                el.getAttribute('data-testid'),
                el.title,
            ]
                .filter(Boolean)
                .join(' ');
            return /\bnext\b/i.test(label) && !/question/i.test(label);
        });
        if (explicit) return explicit;

        // 2. Right-edge chevron button (like the '>' button on the far right of NetAcad's curriculum view)
        const rightEdge = candidates.find((el) => {
            const rect = el.getBoundingClientRect();
            const isOnRightEdge = rect.left > window.innerWidth * 0.88 && rect.top > 120 && rect.bottom < window.innerHeight - 40;
            const isSmallNavBtn = rect.width <= 72 && rect.height <= 90;
            return isOnRightEdge && isSmallNavBtn;
        });
        return rightEdge || null;
    }

    function getScrollableContainers() {
        const list = [];
        const seen = new Set();

        function addIfScrollable(el) {
            if (!el || seen.has(el)) return;
            const style = el === document.scrollingElement ? null : window.getComputedStyle(el);
            if (style && style.overflowY === 'hidden') return;
            if (el.scrollHeight > el.clientHeight + 20) {
                seen.add(el);
                list.push(el);
            }
        }

        addIfScrollable(document.scrollingElement || document.documentElement);
        for (const el of querySelectorAllDeep('*')) {
            addIfScrollable(el);
        }
        return list;
    }

    function setFastPlaybackRate(video) {
        for (const rate of [16, 8, 4, 2]) {
            try {
                video.playbackRate = rate;
                if (video.playbackRate >= rate) return;
            } catch (_) {
                /* try lower rate */
            }
        }
    }

    async function completeVideosInDocument() {
        const playCandidates = querySelectorAllDeep(
            '.mejs-overlay-play, .mejs-overlay-button, .vjs-big-play-button, .mejs__overlay-play, ' +
            '[aria-label*="play" i], [title*="play" i], [class*="play-btn" i], [class*="play-button" i], ' +
            '[class*="playBtn" i], [class*="media-play" i], [class*="video-play" i], ' +
            '[class*="media"] button, [class*="video"] button'
        ).filter((el) => {
            if (!isVisible(el) || isDisabled(el)) return false;
            const label = cleanText(el.getAttribute('aria-label') || el.title || el.innerText || '');
            if (/pause|replay|playlist|display|player|mute|volume|fullscreen|caption|subtitle|transcript|download|speed|setting/i.test(label)) {
                return false;
            }
            const rect = el.getBoundingClientRect();
            return rect.width >= 20 && rect.height >= 20 && rect.width <= 320;
        });

        let videos = querySelectorAllDeep('video');
        if (!playCandidates.length && !videos.length) return;

        for (const btn of playCandidates) {
            if (!state.running) return;
            try {
                btn.scrollIntoView({ block: 'center', behavior: 'instant' });
                dispatchClickSequence(btn, null);
                await sleep(600);
            } catch (_) {
                /* ignore */
            }
        }

        // Re-query videos in case clicking Play mounted the <video> element
        for (let w = 0; w < 10; w++) {
            if (!state.running) return;
            videos = querySelectorAllDeep('video');
            if (videos.length) break;
            await sleep(250);
        }

        for (const video of videos) {
            if (!state.running) return;
            try {
                video.scrollIntoView({ block: 'center', behavior: 'instant' });
                video.muted = true;
                video.setAttribute('muted', '');
                await video.play().catch(() => {});

                // Wait up to 3s for metadata/duration
                for (let w = 0; w < 15; w++) {
                    if (!state.running) return;
                    if (Number.isFinite(video.duration) && video.duration > 0) break;
                    await sleep(200);
                }

                const maxWaitMs = 120000;
                const startedAt = Date.now();
                let blockedCount = 0;

                while (state.running && !video.ended && Date.now() - startedAt < maxWaitMs) {
                    setFastPlaybackRate(video);
                    if (video.paused && !video.ended) {
                        const played = await video.play().then(() => true).catch(() => false);
                        if (!played && video.paused) {
                            blockedCount++;
                            // Autoplay blocked by browser: step currentTime forward cleanly
                            if (blockedCount >= 2 && Number.isFinite(video.duration) && video.duration > 0) {
                                const step = Math.max(1, video.duration / 8);
                                video.currentTime = Math.min(video.duration, video.currentTime + step);
                                video.dispatchEvent(new Event('timeupdate', { bubbles: true }));
                            }
                        }
                    }

                    if (Number.isFinite(video.duration) && video.duration > 0) {
                        const pct = Math.min(100, Math.round((video.currentTime / video.duration) * 100));
                        uiUpdate(`Completing video (${pct}%)...`, 'info');
                        if (video.currentTime >= video.duration - 0.25) {
                            break;
                        }
                    } else {
                        uiUpdate('Playing video...', 'info');
                    }
                    await sleep(450);
                }

                if (state.running && !video.ended) {
                    if (Number.isFinite(video.duration) && video.duration > 0) {
                        video.currentTime = video.duration;
                        video.dispatchEvent(new Event('timeupdate', { bubbles: true }));
                    }
                    video.dispatchEvent(new Event('ended', { bubbles: true }));
                }
                await sleep(500);
            } catch (_) {
                /* ignore cross-origin or unready media */
            }
        }
    }

    async function stepScrollCurrentDocument(durationMs = 4000) {
        const containers = getScrollableContainers();
        const steps = Math.max(12, Math.min(24, Math.round(durationMs / 320)));
        const stepDelay = Math.max(250, Math.floor(durationMs / steps));

        for (let s = 1; s <= steps; s++) {
            if (!state.running) return;
            const ratio = s / steps;
            for (const el of containers) {
                const maxScroll = el.scrollHeight - el.clientHeight;
                if (maxScroll > 0) {
                    const targetTop = Math.round(maxScroll * ratio);
                    try {
                        el.scrollTo({ top: targetTop, behavior: 'smooth' });
                    } catch (_) {
                        el.scrollTop = targetTop;
                    }
                    el.scrollTop = targetTop;
                    el.dispatchEvent(new Event('scroll', { bubbles: true }));
                }
            }
            window.dispatchEvent(new Event('scroll'));
            await sleep(stepDelay);
        }
    }

    async function stepScrollAndCompleteMedia(durationMs = 4000) {
        await stepScrollCurrentDocument(durationMs);
        if (!state.running) return;
        await completeVideosInDocument();
    }

    async function autoReadFlow() {
        if (state.running) {
            uiUpdate('Automation is already running.', 'warning');
            return false;
        }

        const settings = await getStoredSettings();
        state.running = true;
        uiShow();
        uiSetStop(true);

        let pagesVisited = 0;
        const maxPages = 200;

        try {
            while (state.running && pagesVisited < maxPages) {
                pagesVisited++;
                const scrollDuration = Math.max(3500, settings.readingDelayMs);
                uiUpdate(`Page ${pagesVisited}: scrolling slowly & completing videos...`, 'info');

                state.pendingFrames = 0;
                broadcastToFrames({ type: 'SCROLL_PAGE', durationMs: scrollDuration });
                await stepScrollAndCompleteMedia(scrollDuration);

                // Wait for all child iframes to finish scrolling AND video playback
                while (state.running && state.pendingFrames > 0) {
                    await sleep(400);
                }

                if (!state.running) break;
                await sleep(800);
                if (!state.running) break;

                const nextBtn = findNextPageButton();
                if (!nextBtn) {
                    uiUpdate(`Finished! Traversed ${pagesVisited} page(s); no next-page button remaining.`, 'success');
                    return true;
                }

                nextBtn.click();
                await sleep(1200);
            }

            if (!state.running) {
                uiUpdate(`Stopped after ${pagesVisited} page(s).`, 'warning');
            } else {
                uiUpdate(`Reached safety limit (${maxPages} pages).`, 'warning');
            }
            return true;
        } finally {
            state.running = false;
            uiSetStop(false);
        }
    }

    // ─── Overlay UI (Top Frame Only) ──────────────────────────────────────────

    function showOverlay() {
        if (!IS_TOP || progressOverlay?.isConnected) return;
        document.getElementById('an-overlay-style')?.remove();

        const style = document.createElement('style');
        style.id = 'an-overlay-style';
        style.textContent = `
            #an-overlay{position:fixed;right:20px;bottom:20px;z-index:2147483647;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
            #an-panel{box-sizing:border-box;width:min(400px,calc(100vw - 32px));padding:16px 18px;border:1px solid #0e7490;border-radius:14px;background:#0f172a;color:#f1f5f9;box-shadow:0 24px 64px rgba(0,0,0,.55)}
            #an-header{display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;color:#22d3ee;font-size:13px;font-weight:700}
            #an-close{border:0;background:transparent;color:#94a3b8;font-size:18px;cursor:pointer}
            #an-msg{min-height:38px;margin-bottom:12px;white-space:pre-wrap;word-break:break-word;font-size:12px;line-height:1.55;color:#a5f3fc}
            #an-msg.success{color:#86efac} #an-msg.warning{color:#fde68a} #an-msg.error{color:#fca5a5}
            #an-stop{width:100%;padding:8px 16px;border:0;border-radius:7px;background:#dc2626;color:#fff;font-size:12px;font-weight:700;cursor:pointer}
            #an-stop[hidden]{display:none}
        `;
        (document.head || document.documentElement).appendChild(style);

        progressOverlay = document.createElement('div');
        progressOverlay.id = 'an-overlay';
        progressOverlay.innerHTML = `
            <div id="an-panel" role="status" aria-live="polite">
                <div id="an-header"><span>Auto NetAcad</span><button id="an-close" type="button" aria-label="Close">×</button></div>
                <div id="an-msg">Starting...</div>
                <button id="an-stop" type="button">Stop</button>
            </div>`;
        document.body.appendChild(progressOverlay);

        progressOverlay.querySelector('#an-close').addEventListener('click', () => {
            broadcastStopToFrames();
            progressOverlay.remove();
            progressOverlay = null;
        });
        progressOverlay.querySelector('#an-stop').addEventListener('click', () => {
            broadcastStopToFrames();
            updateOverlayLocal('Stopping after current step...', 'warning');
        });
    }

    function setStopButtonLocal(visible) {
        const button = progressOverlay?.querySelector('#an-stop');
        if (button) button.hidden = !visible;
    }

    function updateOverlayLocal(message, tone = 'info') {
        const element = progressOverlay?.querySelector('#an-msg');
        if (element) {
            element.textContent = message;
            element.className = tone;
        }
    }

    // ─── Message Listener ─────────────────────────────────────────────────────

    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
        const action = typeof message === 'string' ? message : message?.action || '';

        if (action === 'stop') {
            if (IS_TOP) broadcastStopToFrames();
            else state.running = false;
            sendResponse({ ok: true });
            return false;
        }

        if (action === 'solveQuiz') {
            const hasQuestions = findQuestionContainers().length > 0;
            if (!hasQuestions) return false;
            solveQuizFlow()
                .then((ok) => sendResponse({ ok }))
                .catch((err) => sendResponse({ ok: false, error: err.message }));
            return true;
        }

        if (action === 'autoRead') {
            const hasNext = Boolean(findNextPageButton());
            if (!hasNext) return false;
            autoReadFlow()
                .then((ok) => sendResponse({ ok }))
                .catch((err) => sendResponse({ ok: false, error: err.message }));
            return true;
        }

        return false;
    });

    // Non-invasive quiz landing notification; starting and answering remain user-controlled.
    let quizNoticeShown = false;
    function detectQuizLanding() {
        const title = document.body?.innerText || '';
        const start = [...document.querySelectorAll('button, [role="button"]')].find(
            el => isVisible(el) && /^start$/i.test((el.innerText || '').trim())
        );
        const landing = Boolean(start && /check your understanding|unlimited attempts|questions.*required to pass/i.test(title));
        if (!landing) { quizNoticeShown = false; return; }
        if (quizNoticeShown) return;
        quizNoticeShown = true;
        uiShow();
        uiUpdate('Quiz detected. Click Start on the course page when ready.', 'info');
    }
    let quizDetectionTimer;
    const quizObserver = new MutationObserver(() => {
        clearTimeout(quizDetectionTimer);
        quizDetectionTimer = setTimeout(detectQuizLanding, 250);
    });
    if (document.body) {
        quizObserver.observe(document.body, { childList: true, subtree: true, characterData: true });
        detectQuizLanding();
    }

    console.log(`[AutoNetAcad] Content script v1.0.0 loaded (${IS_TOP ? 'top' : 'frame'}).`);
})();
