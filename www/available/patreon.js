'use strict';

const { getWwwT, resolveWwwLocale, i18n } = require('../locale');
const { rejectIfPatreonRateLimited } = require('../limits');

function mount(www) {
    const schema = require('../../modules/db/schema');
    const patreonTiers = require('../../modules/patreon/patreon-tiers');
    const patreonSync = require('../../modules/patreon/patreon-sync');
    const security = require('../../utils/security');

    // Key only from header to avoid leaking via URL (query), Referer, or logs.
    function getPatreonKeyFromRequest(req) {
        const raw = req.headers['x-patreon-key'];
        return (typeof raw === 'string' ? raw : '') || '';
    }

    // Ignore dashes and spaces so "Y8YW-JQIP-WDJ3-LB1Q" and "Y8YWJQIPWDJ3LB1Q" both work.
    function normalizePatreonKey(key) {
        return (typeof key === 'string' ? key : '').replaceAll(/[\s-]/g, '').toUpperCase();
    }

    /** Find member by key (allowed to log in even when switch is false). */
    async function findPatreonMemberByKey(key) {
        const normalized = normalizePatreonKey(key);
        if (!normalized || normalized.length !== 16) return null;
        const hashed = security.hashPatreonKey(normalized);
        return await schema.patreonMember.findOne({ keyHash: hashed }).lean();
    }

    function toMemberResponse(doc, locale) {
        if (!doc) return null;
        const maxSlots = patreonTiers.getMaxSlotsForLevel(doc.level);
        const tierLabel = patreonTiers.getTierLabel(doc.level, locale);
        return {
            patreonName: doc.patreonName,
            level: doc.level,
            tierLabel,
            name: doc.name,
            notes: doc.notes,
            switch: doc.switch,
            vipGraceUntil: doc.vipGraceUntil || null,
            startDate: doc.startDate,
            history: doc.history || [],
            slots: doc.slots || [],
            maxSlots
        };
    }

    const PATREON_SLOT_RULES = {
        TARGET_ID_MAX: 64,
        NAME_MAX: 50,
        ALLOWED_PLATFORMS: ['discord', 'line', 'telegram', 'whatsapp'],
        // Allow common ID tokens only; no whitespace or control chars.
        TARGET_ID_PATTERN: /^[A-Za-z0-9_.:@-]+$/
    };

    /**
     * Normalize and validate one Patreon slot payload.
     * Empty targetId is allowed (unused slot), consistent with current UI.
     * @param {any} rawSlot
     * @param {number} index - 0-based slot index
     * @returns {{ valid: boolean, slot?: object, error?: string }}
     */
    function normalizeAndValidatePatreonSlot(rawSlot, index, locale) {
        const t = i18n.createTranslator(locale || i18n.DEFAULT_LOCALE);
        const slot = rawSlot || {};
        const targetId = String(slot.targetId || '').trim();
        const targetTypeRaw = String(slot.targetType || '').trim();
        const targetType = targetTypeRaw === 'channel' ? 'channel' : (targetTypeRaw === 'user' ? 'user' : '');
        const platform = String(slot.platform || '').trim();
        const name = String(slot.name || '').trim();
        const sw = !!(slot.switch !== false);

        if (targetId.length > PATREON_SLOT_RULES.TARGET_ID_MAX) {
            return {
                valid: false,
                error: t('www.patreon.slot_target_id_too_long', { index: index + 1, max: PATREON_SLOT_RULES.TARGET_ID_MAX })
            };
        }
        if (name.length > PATREON_SLOT_RULES.NAME_MAX) {
            return {
                valid: false,
                error: t('www.patreon.slot_name_too_long', { index: index + 1, max: PATREON_SLOT_RULES.NAME_MAX })
            };
        }

        // For non-empty IDs, enforce a safe token format.
        if (targetId && !PATREON_SLOT_RULES.TARGET_ID_PATTERN.test(targetId)) {
            return {
                valid: false,
                error: t('www.patreon.slot_target_id_invalid', { index: index + 1 })
            };
        }

        // Empty targetId means this slot is unused: don't force platform selection.
        if (!targetId) {
            return {
                valid: true,
                slot: {
                    targetId: '',
                    targetType: '',
                    platform: '',
                    name,
                    switch: sw
                }
            };
        }

        if (!targetType) {
            return {
                valid: false,
                error: t('www.patreon.slot_target_type_required', { index: index + 1 })
            };
        }

        // For used slots, keep platform strict to current supported list.
        if (!PATREON_SLOT_RULES.ALLOWED_PLATFORMS.includes(platform.toLowerCase())) {
            return {
                valid: false,
                error: t('www.patreon.slot_invalid_platform', { index: index + 1 })
            };
        }

        return {
            valid: true,
            slot: {
                targetId,
                targetType,
                platform,
                name,
                switch: sw
            }
        };
    }

    function slotHasTarget(slot) {
        return !!(slot && String(slot.targetId || '').trim());
    }

    function formatSlotDetail(slot, index) {
        const targetId = String((slot && slot.targetId) || '').trim() || '-';
        const targetType = String((slot && slot.targetType) || '').trim() || '-';
        const platform = String((slot && slot.platform) || '').trim() || '-';
        const name = String((slot && slot.name) || '').trim() || '-';
        return `slot#${index + 1} ${targetId} - ${targetType} - ${platform} - ${name}`;
    }

    function buildSlotHistoryEntries(oldSlots, newSlots) {
        const entries = [];
        const maxLen = Math.max(oldSlots.length, newSlots.length);
        for (let i = 0; i < maxLen; i++) {
            const oldRaw = oldSlots[i];
            const newRaw = newSlots[i];
            const oldSlot = oldRaw ? {
                targetId: oldRaw.targetId || '',
                targetType: oldRaw.targetType || '',
                platform: oldRaw.platform || '',
                name: oldRaw.name || '',
                switch: oldRaw.switch !== false
            } : { targetId: '', targetType: '', platform: '', name: '', switch: true };
            const newSlot = newRaw ? {
                targetId: newRaw.targetId || '',
                targetType: newRaw.targetType || '',
                platform: newRaw.platform || '',
                name: newRaw.name || '',
                switch: newRaw.switch !== false
            } : { targetId: '', targetType: '', platform: '', name: '', switch: true };
            const oldHas = slotHasTarget(oldSlot);
            const newHas = slotHasTarget(newSlot);

            if (!oldHas && newHas) {
                entries.push({
                    at: new Date(),
                    action: 'add',
                    source: 'web',
                    reason: 'slot_add',
                    detail: formatSlotDetail(newSlot, i)
                });
                continue;
            }
            if (oldHas && !newHas) {
                entries.push({
                    at: new Date(),
                    action: 'remove',
                    source: 'web',
                    reason: 'slot_remove',
                    detail: formatSlotDetail(oldSlot, i)
                });
                continue;
            }
            if (!oldHas && !newHas) continue;

            const changedMeta = (
                String(oldSlot.targetId || '') !== String(newSlot.targetId || '') ||
                String(oldSlot.targetType || '') !== String(newSlot.targetType || '') ||
                String(oldSlot.platform || '') !== String(newSlot.platform || '') ||
                String(oldSlot.name || '') !== String(newSlot.name || '')
            );
            if (changedMeta) {
                entries.push({
                    at: new Date(),
                    action: 'update',
                    source: 'web',
                    reason: 'slot_update',
                    detail: `${formatSlotDetail(oldSlot, i)} -> ${formatSlotDetail(newSlot, i)}`
                });
            }

            const oldSwitch = oldSlot.switch;
            const newSwitch = newSlot.switch;
            if (oldSwitch !== newSwitch) {
                entries.push({
                    at: new Date(),
                    action: newSwitch ? 'on' : 'off',
                    source: 'web',
                    reason: 'slot_toggle',
                    detail: formatSlotDetail(newSlot, i)
                });
            }
        }
        return entries;
    }

    www.post('/api/patreon/validate', async (req, res) => {
        if (await rejectIfPatreonRateLimited(req, res)) return;
        const t = getWwwT(req);
        try {
            const key = getPatreonKeyFromRequest(req);
            const member = await findPatreonMemberByKey(key);
            if (!member) {
                res.status(401).json({ error: t('www.patreon.invalid_key') });
                return;
            }
            res.json(toMemberResponse(member, resolveWwwLocale(req)));
        } catch (error) {
            console.error('[Web Server] Patreon validate error:', error.message);
            res.status(500).json({ error: t('www.patreon.server_error') });
        }
    });

    www.get('/api/patreon/me', async (req, res) => {
        if (await rejectIfPatreonRateLimited(req, res)) return;
        const t = getWwwT(req);
        try {
            const key = getPatreonKeyFromRequest(req);
            const member = await findPatreonMemberByKey(key);
            if (!member) {
                res.status(401).json({ error: t('www.patreon.invalid_key') });
                return;
            }
            res.json(toMemberResponse(member, resolveWwwLocale(req)));
        } catch (error) {
            console.error('[Web Server] Patreon me error:', error.message);
            res.status(500).json({ error: t('www.patreon.server_error') });
        }
    });

    www.put('/api/patreon/me/slots', async (req, res) => {
        if (await rejectIfPatreonRateLimited(req, res)) return;
        const locale = resolveWwwLocale(req);
        const t = getWwwT(req);
        try {
            const key = getPatreonKeyFromRequest(req);
            const member = await findPatreonMemberByKey(key);
            if (!member) {
                res.status(401).json({ error: t('www.patreon.invalid_key') });
                return;
            }
            const graceOk = member.vipGraceUntil && new Date(member.vipGraceUntil) > new Date();
            if (!member.switch && !graceOk) {
                res.status(403).json({ error: t('www.patreon.membership_disabled') });
                return;
            }
            const slots = req.body && Array.isArray(req.body.slots) ? req.body.slots : [];
            const maxSlots = patreonTiers.getMaxSlotsForLevel(member.level);
            if (slots.length > maxSlots) {
                res.status(400).json({ error: t('www.patreon.slots_exceed_limit', { max: maxSlots }) });
                return;
            }
            const trimmedSlots = slots.slice(0, maxSlots);
            const normalizedSlots = [];
            for (let i = 0; i < trimmedSlots.length; i++) {
                const validated = normalizeAndValidatePatreonSlot(trimmedSlots[i], i, locale);
                if (!validated.valid) {
                    res.status(400).json({ error: validated.error || t('www.patreon.invalid_slot_payload') });
                    return;
                }
                normalizedSlots.push(validated.slot);
            }
            const oldSlots = Array.isArray(member.slots) ? member.slots : [];
            const historyEntries = buildSlotHistoryEntries(oldSlots, normalizedSlots);
            const updateDoc = { $set: { slots: normalizedSlots } };
            if (historyEntries.length > 0) {
                updateDoc.$push = { history: { $each: historyEntries } };
            }
            await schema.patreonMember.updateOne(
                { _id: member._id },
                updateDoc
            );
            const updated = await schema.patreonMember.findOne({ _id: member._id }).lean();
            await patreonSync.syncMemberSlotsToVip(updated);
            res.json(toMemberResponse(updated, resolveWwwLocale(req)));
        } catch (error) {
            console.error('[Web Server] Patreon slots update error:', error.message);
            res.status(500).json({ error: t('www.patreon.server_error') });
        }
    });

    www.patch('/api/patreon/me/slot/:index', async (req, res) => {
        if (await rejectIfPatreonRateLimited(req, res)) return;
        const t = getWwwT(req);
        try {
            const key = getPatreonKeyFromRequest(req);
            const member = await findPatreonMemberByKey(key);
            if (!member) {
                res.status(401).json({ error: t('www.patreon.invalid_key') });
                return;
            }
            const graceOk = member.vipGraceUntil && new Date(member.vipGraceUntil) > new Date();
            if (!member.switch && !graceOk) {
                res.status(403).json({ error: t('www.patreon.membership_disabled') });
                return;
            }
            const index = Number.parseInt(req.params.index, 10);
            if (Number.isNaN(index) || index < 0 || index >= (member.slots || []).length) {
                res.status(400).json({ error: t('www.patreon.invalid_slot_index') });
                return;
            }
            const body = req.body || {};
            const currentSlotSwitch = member.slots[index] && member.slots[index].switch !== false;
            const newSwitch = body.switch !== undefined ? !!body.switch : !currentSlotSwitch;
            member.slots[index].switch = newSwitch;
            const toggleHistory = slotHasTarget(member.slots[index])
                ? [{
                    at: new Date(),
                    action: newSwitch ? 'on' : 'off',
                    source: 'web',
                    reason: 'slot_toggle',
                    detail: formatSlotDetail(member.slots[index], index)
                }]
                : [];
            const updateDoc = { $set: { slots: member.slots } };
            if (toggleHistory.length > 0) {
                updateDoc.$push = { history: { $each: toggleHistory } };
            }
            await schema.patreonMember.updateOne(
                { _id: member._id },
                updateDoc
            );
            await patreonSync.syncSlotToVip(
                member.slots[index],
                member.level,
                member.keyHash,
                member.name || member.patreonName,
                member
            );
            const updated = await schema.patreonMember.findOne({ _id: member._id }).lean();
            res.json(toMemberResponse(updated, resolveWwwLocale(req)));
        } catch (error) {
            console.error('[Web Server] Patreon slot toggle error:', error.message);
            res.status(500).json({ error: t('www.patreon.server_error') });
        }
    });
}

module.exports = {
    path: '/patreon',
    hosts: ['patreon', 'patreon2'],
    view: 'patreon.html',
    limit: 'card',
    mount
};
