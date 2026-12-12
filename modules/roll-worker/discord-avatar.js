'use strict';

const getAvatar = async (discordMessage, discordClient, avatarUrl = null) => {
    // Prefetched by Discord gateway for Roll Worker (serializable URL only).
    if (avatarUrl && typeof avatarUrl === 'string') {
        return avatarUrl;
    }
    if (!discordMessage) {
        return null;
    }

    // Handle slash command interactions
    if (discordMessage.interaction) {
        // Check for attachments in the interaction
        if (discordMessage.attachments && discordMessage.attachments.size > 0) {
            const attachmentsArray = [...discordMessage.attachments.values()];
            const url = attachmentsArray.find(data => data.contentType && data.contentType.match(/image/i));
            return (url && url.url) || null;
        }

        // Check for referenced message (reply)
        if (discordMessage.reference) {
            try {
                const channel = await discordClient.channels.fetch(discordMessage.reference.channelId);
                const referenceMessage = await channel.messages.fetch(discordMessage.reference.messageId);

                // Check for attachments in the referenced message
                if (referenceMessage.attachments && referenceMessage.attachments.size > 0) {
                    const attachmentsArray = [...referenceMessage.attachments.values()];
                    const url = attachmentsArray.find(data => data.contentType && data.contentType.match(/image/i));
                    if (url && url.url) {
                        return url.url;
                    }
                }

                // Check for embeds with images in the referenced message
                if (referenceMessage.embeds && referenceMessage.embeds.length > 0) {
                    for (const embed of referenceMessage.embeds) {
                        if (embed.image && embed.image.url) {
                            return embed.image.url;
                        }
                        if (embed.thumbnail && embed.thumbnail.url) {
                            return embed.thumbnail.url;
                        }
                    }
                }
            } catch (error) {
                console.error('Error fetching referenced message:', error);
            }
        }

        // Use user's avatar as fallback
        if (discordMessage.author) {
            return discordMessage.author.displayAvatarURL();
        }

        return null;
    }

    // Original code for regular messages
    if (discordMessage.type === 0 && discordMessage.attachments.size === 0) {
        if (!discordMessage.author || !discordMessage.author.displayAvatarURL) {
            return null;
        }
        const member = (discordMessage.guild && await discordMessage.guild.members.fetch(discordMessage.author) || discordMessage.author)
        return member.displayAvatarURL();
    }
    if (discordMessage.type === 0 && discordMessage.attachments.size > 0) {
        const attachmentsArray = [...discordMessage.attachments.values()];
        const url = attachmentsArray.find(data => data.contentType && data.contentType.match(/image/i));
        return (url && url.url) || null;
    }
    //19 = reply
    if (discordMessage.type === 19) {
        const channel = await discordClient.channels.fetch(discordMessage.reference.channelId);
        const referenceMessage = await channel.messages.fetch(discordMessage.reference.messageId)
        const attachmentsArray = [...referenceMessage.attachments.values()];
        const url = attachmentsArray.find(data => data.contentType && data.contentType.match(/image/i));
        return (url && url.url) || null;
    }
    return null;
}

module.exports = { getAvatar };
