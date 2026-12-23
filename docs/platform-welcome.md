# Discord and Telegram welcome messages

## Which text is shown?

Both cards use the existing locale arrays, including the English lines in Chinese welcomes. To change the original content, edit the corresponding language file. The additional quick_start keys describe buttons, practice results and next steps.

| Entry | Source | Details retained |
| --- | --- | --- |
| Bot joins | `welcome.join_message` | About and TRPG wiki |
| First use or Telegram `/start` | `welcome.first_time_message` | 2025 anniversary, survey and portfolio |
| Both | `welcome.i18n_guide` plus the body above | Three command examples, 21 features, four resource links, community notes and server/DM language settings |

Box-drawing headings divide each original message into sections. Keep a resource label and its URL on consecutive lines. Run the adapter tests after editing a locale. A changed section count or command format triggers the original plain text on send.

## Using the cards

- [Discord Components V2](https://docs.discord.com/developers/components/reference) shows the greeting and three examples first. Features, links with notes, and language have their own pages. Opening a page from the guild welcome creates a [private response](https://docs.discord.com/developers/interactions/receiving-and-responding). Further navigation edits that response or the user's DM. The shared welcome stays on the first page.
- Practice accepts a fixed percentile roll or five independent CoC checks at 80. The old single check at 60 remains available to previously sent cards. Practice sends no campaign or player IDs to the dice modules. DM delivery failure must never redirect the content to a public channel.
- [Telegram copy buttons](https://core.telegram.org/bots/api#inlinekeyboardbutton) put a command on the clipboard. Players paste and send it, replying to the bot in a group. Features, notes and language use [expandable quotes](https://core.telegram.org/bots/api#html-style) within one message so readers do not change each other's view. Keep the same forum topic on retries.
- Only a definite format rejection triggers a plain fallback. Preserve the full original text, splitting long Discord messages on line boundaries. Avoid retrying ambiguous delivery errors.

## Acceptance

| Element | What the player learns | Check |
| --- | --- | --- |
| `1D100` | One roll gives a number from 1 to 100. | Try the practice key in a guild and DM. |
| `.5 cc 80` | Five checks use skill 80 each. | Check five independent results in Discord and one complete copied command in Telegram. |
| `bothelp` | Find dice, character sheets and GM tools. | Check the third example and the Telegram copy button. |
| Features and links | Which tools exist and where to learn more. | Compare every source line and URL in all three locales. |
| Language | Server settings require an admin. DM settings affect one user. | Verify the guide and Discord slash note remain visible. |
| Delivery | The shared welcome is unchanged by another reader. | Check two clients, closed DMs, forum topics and fallback messages. |

Run `yarn test --runInBand --runTestsByPath test/platform-welcome.test.js test/telegram-social-video-gateway.test.js test/lang-keys.test.js`. The offline tests use real dice modules, Discord builders and a simulated grammY transport. Client layout, private visibility and clipboard behavior still need live client verification.
