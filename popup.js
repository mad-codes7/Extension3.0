/**
 * Auto NetAcad - Popup Script
 */
(function () {
    'use strict';

    const autoReadBtn       = document.getElementById('autoRead');
    const solveQuizBtn      = document.getElementById('solveQuiz');
    const autoSubmitToggle  = document.getElementById('autoSubmit');
    const readingDelayInput = document.getElementById('readingDelay');
    const btnGemini         = document.getElementById('btn-provider-gemini');
    const btnGroq           = document.getElementById('btn-provider-groq');
    const panelGemini       = document.getElementById('panel-gemini');
    const panelGroq         = document.getElementById('panel-groq');
    const keyInput          = document.getElementById('key');
    const modelSelect       = document.getElementById('model-select');
    const keyStatus         = document.getElementById('key-status');
    const groqKeyInput      = document.getElementById('groq-key');
    const groqModelSelect   = document.getElementById('groq-model-select');
    const groqKeyStatus     = document.getElementById('groq-key-status');
    const saveBtn           = document.getElementById('save');

    let currentProvider = 'gemini';

    function applyProviderUI(provider) {
        currentProvider = provider === 'groq' ? 'groq' : 'gemini';
        if (currentProvider === 'groq') {
            btnGemini.classList.remove('active');
            btnGroq.classList.add('active');
            panelGemini.classList.add('hidden');
            panelGroq.classList.remove('hidden');
        } else {
            btnGroq.classList.remove('active');
            btnGemini.classList.add('active');
            panelGroq.classList.add('hidden');
            panelGemini.classList.remove('hidden');
        }
    }

    function setSelectIfValid(selectEl, value) {
        if (!value) return;
        const exists = [...selectEl.options].some((opt) => opt.value === value);
        if (exists) selectEl.value = value;
    }

    function getSettingsPayload() {
        const delay = parseFloat(readingDelayInput.value);
        return {
            provider: currentProvider,
            geminiApiKey: keyInput.value.trim(),
            groqApiKey: groqKeyInput.value.trim(),
            geminiModel: modelSelect.value,
            groqModel: groqModelSelect.value,
            autoSubmit: autoSubmitToggle.checked,
            readingDelay: Number.isFinite(delay) && delay >= 0.5 ? delay : 7,
        };
    }

    function saveSettings() {
        const settings = getSettingsPayload();
        chrome.storage.local.set(settings, () => {
            saveBtn.textContent = 'Saved ✓';
            saveBtn.classList.add('saved');
            keyStatus.textContent = settings.geminiApiKey ? '✅ Gemini key saved.' : 'Required for auto-solving quizzes.';
            groqKeyStatus.textContent = settings.groqApiKey ? '✅ Groq key saved.' : 'Free key at console.groq.com';
            setTimeout(() => {
                saveBtn.textContent = 'Save Settings';
                saveBtn.classList.remove('saved');
            }, 2000);
        });
    }

    function loadSettings() {
        chrome.storage.local.get(
            ['provider', 'apiKey', 'geminiApiKey', 'groqApiKey', 'model', 'geminiModel', 'groqModel', 'autoSubmit', 'readingDelay'],
            (result) => {
                const geminiKey = result.geminiApiKey || result.apiKey || '';
                const groqKey = result.groqApiKey || '';

                if (geminiKey) {
                    keyInput.value = geminiKey;
                    keyStatus.textContent = '✅ Gemini key saved.';
                }
                if (groqKey) {
                    groqKeyInput.value = groqKey;
                    groqKeyStatus.textContent = '✅ Groq key saved.';
                }

                setSelectIfValid(modelSelect, result.geminiModel || result.model);
                setSelectIfValid(groqModelSelect, result.groqModel);

                autoSubmitToggle.checked = result.autoSubmit === true;
                if (result.readingDelay) readingDelayInput.value = result.readingDelay;

                applyProviderUI(result.provider === 'groq' ? 'groq' : 'gemini');
            }
        );
    }

    function getActiveTab() {
        return new Promise((resolve) => {
            chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
                resolve(tabs[0] || null);
            });
        });
    }

    async function sendToTab(action) {
        const tab = await getActiveTab();
        if (!tab || !tab.url || !tab.url.includes('netacad.com')) {
            showToast('⚠️ Please open a Cisco NetAcad course page first.');
            return;
        }

        chrome.tabs.sendMessage(tab.id, { action }, (response) => {
            if (chrome.runtime.lastError) {
                showToast(
                    action === 'solveQuiz'
                        ? '⚠️ No quiz found on this view (or reload the NetAcad tab).'
                        : '⚠️ No next-page button found (or reload the NetAcad tab).'
                );
                return;
            }
            if (response?.ok === false) {
                showToast(response.error || 'Could not start that action.');
                return;
            }
            window.close();
        });
    }

    function showToast(message) {
        let toast = document.getElementById('an-toast');
        if (!toast) {
            toast = document.createElement('div');
            toast.id = 'an-toast';
            toast.style.cssText = `
                position: fixed; bottom: 12px; left: 12px; right: 12px;
                background: #1e293b; color: #fde68a; border-radius: 8px;
                padding: 10px 14px; font-size: 12px; z-index: 9999;
                border: 1px solid #475569;
            `;
            document.body.appendChild(toast);
        }
        toast.textContent = message;
        setTimeout(() => {
            if (toast.parentNode) toast.remove();
        }, 4000);
    }

    btnGemini.addEventListener('click', () => {
        applyProviderUI('gemini');
        chrome.storage.local.set({ provider: 'gemini' });
    });

    btnGroq.addEventListener('click', () => {
        applyProviderUI('groq');
        chrome.storage.local.set({ provider: 'groq' });
    });

    autoReadBtn.addEventListener('click', () => {
        chrome.storage.local.set(getSettingsPayload(), () => sendToTab('autoRead'));
    });

    solveQuizBtn.addEventListener('click', () => {
        const settings = getSettingsPayload();
        const activeKey = settings.provider === 'groq' ? settings.groqApiKey : settings.geminiApiKey;
        const label = settings.provider === 'groq' ? 'Groq' : 'Gemini';

        if (!activeKey) {
            showToast(`⚠️ Please enter your ${label} API key first.`);
            (settings.provider === 'groq' ? groqKeyInput : keyInput).focus();
            return;
        }
        chrome.storage.local.set(settings, () => sendToTab('solveQuiz'));
    });

    saveBtn.addEventListener('click', saveSettings);

    [keyInput, groqKeyInput].forEach((input) => {
        input.addEventListener('keypress', (e) => {
            if (e.key === 'Enter') saveSettings();
        });
    });

    autoSubmitToggle.addEventListener('change', () => {
        chrome.storage.local.set({ autoSubmit: autoSubmitToggle.checked });
    });

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', loadSettings, { once: true });
    } else {
        loadSettings();
    }
})();
