# 梦定宝可梦

在主菜单选择「梦定宝可梦」。每位训练家最多可以确认两只不同的伙伴，原有初始宝可梦全部保留。以前已经确认过一只的玩家可以直接点「再选一只」。

1. 回答关于旅行地区、探索地点和救援方式的三道题，预览匹配到的宝可梦、梦特和被动。
2. 想保留答案时点「换一只」，系统会从符合答案的其他宝可梦中重新匹配。也可以点「重新答题」或直接退出。预览不解锁宝可梦，不占用名额。
3. 只有点「确定选择」才会获得当时显示的那只伙伴。确认后不能更换。第二只的选择流程相同，第一只会一直保留。

## 能力和奖励

- 在初始宝可梦选择界面，默认编号升序时，两只伙伴按确认顺序排在最前面，用金色底框标记。它们仍占用正常的队伍点数。
- 每只伙伴的六项个体值均为 31。梦特和被动均解锁，已保存的特性选择与被动开关会保留。
- 在「管理招式」中可从当前形态已实装的升级招式、蛋招式和兼容招式机中选最多四招。特殊挑战仍遵守原本的限制。
- 用任一伙伴、其进化形态或包含它的融合形态完成一次有效通关，可额外获得一张中级扭蛋券（5 抽）。两只都在队时只发一次。每日挑战沿用原有首次通关限制。独立的双人闯关使用专属队伍和结算规则。

## 存档与自托管

已确认的伙伴保存在系统存档的 `dreamPartnerId` 和 `secondDreamPartnerId`，同一账号的所有存档槽共享。旧存档无需手动迁移。离线访客的伙伴保存在当前浏览器的本地存档中。

在线入口由 `GET /account/info` 的 `supportsDreamPartner` 控制。两个接口都需要登录，并携带当前会话标识 `clientSessionId` 和第几个名额 `slot`（1 或 2）。

- `POST /dream/preview` 接收三个答案 `answers`，返回候选的 `dreamPartnerId`。服务器只在独立的 `dream_previews` 表中保留每个账号的最近一次候选，重选会使之前的候选失效。
- `POST /dream/confirm` 接收预览的 `dreamPartnerId`。服务器在一次事务内核对会话、名额和候选，保存选择并清除预览。重复确认同一名额的同一只伙伴会返回原结果。
- 旧客户端的 `POST /dream/claim` 只处理第一只伙伴。系统存档和联合存档更新都检查两只伙伴是否一致。客户端在加载时根据已确认的编号还原解锁内容，避免网络中断造成漏发。

部署时请配套更新前端、`backend/server.py` 和 `backend/dream_pool.json`。自托管脚本已包含匹配表。在线匹配由服务器完成，离线构建使用同一份表。每组答案应至少保留三个不同候选，以便排除第一只伙伴和当前预览。调整匹配表后，用下列测试检查候选、问答、存档和通关奖励。

```sh
pnpm exec vitest run test/tests/system/dream-partner.test.ts test/tests/ui/dream-partner*.test.ts test/tests/api/pokerogue-system-savedata-api.test.ts test/tests/phases/game-over-phase.test.ts
python3 -m unittest discover -s selfhost/backend
```
