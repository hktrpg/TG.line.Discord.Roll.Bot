'use strict';

// Only look up the destination when a level-up actually occurs, including worker replies.
async function deliverLevelUp({ guild, groupid, content, model }) {
    if (!model || !groupid) return false;
    try {
        const config = await model.findOne({ groupid }, { levelChannelId: 1 }).lean();
        if (!config?.levelChannelId) return false;
        if (guild?.id !== groupid) return true;
        const channel = await guild.channels.fetch(config.levelChannelId);
        if (channel?.guildId !== groupid || !channel.isTextBased() || typeof channel.send !== 'function') {
            console.warn('[Level] Configured destination unavailable');
            return true;
        }
        await channel.send({ content, allowedMentions: { parse: [] } });
    } catch {
        // A stale channel or failed lookup must not redirect notifications to another room.
        console.warn('[Level] Could not deliver level notification');
    }
    return true;
}

module.exports = { deliverLevelUp };
