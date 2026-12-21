# Discord and Telegram welcome messages

Use a real example first, then offer help and language settings. The short path follows [Avrae's getting started guide](https://avrae.readthedocs.io/en/stable/cheatsheets/get_started.html). The combination of text and buttons follows the [Miss Rose welcome guide](https://missrose.org/docs/greetings/).

## Interaction contract

- [Discord Components V2](https://docs.discord.com/developers/components/reference) uses a container with two section buttons, a separator and guide links. A V2 message must not include ordinary content or embeds. Handle the two allowlisted practice IDs before the generic button handler. Acknowledge the interaction privately in guilds and edit only that response. Practice calls the dice modules with fixed inputs and no player, guild or channel identity. Never resend a failed DM in public.
- [Telegram inline buttons](https://core.telegram.org/bots/api#inlinekeyboardbutton) copy an example instead of executing a roll. The user must paste and send it. In groups, replying directly to the bot also works under [privacy mode](https://core.telegram.org/bots/faq#what-messages-will-my-bot-get). The HTML language and support note uses an expandable quote. Keep all sends and fallbacks in the same forum topic. The explicit /start command is replayable.
- Keep the plain fallback short. Retry only a known format rejection, never a timeout or a permission failure. LINE and WhatsApp keep the existing welcome content.

## Copy and release checks

| Location | What the player learns | Verification |
| --- | --- | --- |
| First example | 1D100 rolls a number from 1 to 100. | Read the second line and trigger the practice or copy button. |
| CoC example | A check against 60 succeeds on 60 or below. | Confirm the check uses cc 60 in every locale. |
| Discord result | Practice does not count towards the game. The result offers a modifier or a different skill value. | Click with a second account present and check the shared card is unchanged. |
| Telegram actions | Copying alone does not send anything. | Check the clipboard before replying to the bot, both in a group topic and in private. |
| Language | Group admins and DM users change different settings. | Compare a group join with a private welcome in zh-tw, zh-hans and en. |
| Failure | The fallback still provides usable commands and links. | Reject the rich payload in the adapter tests. Do not retry uncertain delivery. |

Run the adapter checks with `yarn test --runInBand --runTestsByPath test/platform-welcome.test.js test/telegram-social-video-gateway.test.js test/lang-keys.test.js`. Live client layout, clipboard behavior and private visibility require a dedicated test guild and chat before release.
