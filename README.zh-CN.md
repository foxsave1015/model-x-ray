# model-x-ray（中文）

一个模型中转站（reseller）可以按旗舰模型向你收费、用穿了名字的外衣的廉价微调回答你、为了省 token 把你的 system prompt 剥掉、压缩它 advertised 的上下文、把 token 计数灌水——而你的聊天体验看起来完全正常。答案里看不出任何端倪。

但大部分会在协议层露出来。把它指向任意 OpenAI 兼容端点：

```sh
node xray/core.mjs --base-url https://your-relay.example/v1 --model the-id-you-bought
```

它问的是基准测试和网关健康检查都跳过的两个问题：

- 你拿到的是不是你付钱买的那个模型——14 个为中转站的常见套路写的探针（fourteen probes）
- 这个端点 behave 的方式，是否就是 agent 框架默默假设的那样——另外 20 项（20 more），覆盖 tool-call 流式、`tool_choice`、`json_schema`、reasoning 分离、usage 记账和错误语义

不是连通性测试，也不是质量基准。零依赖，所以它可以跑在一台与世隔绝的推理机上，紧挨着被测的模型。退出码 0 / 1 / 2（全通过 / 有失败 / 连不上），因此可以直接作为 CI 闸门。

> 实验性诊断工具。请读 [DISCLAIMER.md](DISCLAIMER.md)。

英文原文见 [README.md](README.md)；本文件与它同一套结构、同一套事实。

[![CI](https://github.com/foxsave1015/model-x-ray/actions/workflows/ci.yml/badge.svg)](https://github.com/foxsave1015/model-x-ray/actions/workflows/ci.yml)

## 抓住一个中转站

一个廉价后端穿上多个模型名字，是最经典的形态。下面是针对**本仓库自己模拟的**那种后端的一次实测——先 `node xray/mock-server.mjs --profile one-backend-many-names`，再把 x-ray 指过去。其他所有回答都很流畅。露馅的地方：

```
model-names-diverge          fail     two advertised model ids are not the same backend answering under two names

failures and unknowns:
  model-names-diverge: "mock-model" and "mock-model-pro" returned byte-identical content and identical usage  (the classic one-backend-many-names shape: same answer, same token accounting)
```

两个"不同"的模型返回了逐字节相同的内容，**并且** token 计数也相同。没有任何真实模型对会这样。

## 测中转站（reseller）

一个会重命名你的模型、把十个产品名映射到一个后端、为了省 token 丢掉你的 system prompt、压缩 advertised 的上下文、或者把你要付费的计数灌水的中转站，会答得漂亮，同时在作弊。下面这些检查里有 14 项只为这个场景存在，别无他用；第 14 项需要你先说出广告里声称的是什么：

| 检查 | 它证明了什么 |
|---|---|
| `response-echoes-model` | 响应里的 `model` 字段就是你要的那个模型 |
| `model-names-diverge` | 两个 advertised id 不是同一个后端在两个名字下回答 |
| `system-role-honoured` | 放在 system 消息里的 canary 指令能穿过传输层存活下来 |
| `needle-recall-exact` | 埋在 prompt 中间的唯一编码原样回来 |
| `usage-plausible` | 上报的 `prompt_tokens` 落在实际发送的 prompt 的合理区间内 |
| `completion-plausible` | 上报的 `completion_tokens` 与你实际收到的答案相称，而不是一整段你没见过的思维链 |
| `stream-usage-plausible` | 对*流式* usage chunk 做同样的审计——那是另一条代码路径，计费方式可能不同 |
| `temperature-honoured` | 六次高温调用不应是六个一模一样的答案（缓存回放看起来就像活模型） |
| `cache-ttl-replay` | 答案一致、但过了某个时间窗就变"新鲜"的，是按次计费的 TTL 缓存 |
| `billing-path-parity` | 同一个 prompt 无论走 JSON 还是 SSE 返回，`prompt_tokens` 应当一致——一两个 token 的偏差（有些网关在一条路上把 SSE 的 `role` delta 计入）会以 unknown 上报并给出两个计数；超过它就是两套账，而且至少有一套是编的 |
| `billing-output-parity` | 两条路上同一段可见答案应得到同样的 `completion_tokens`；当两条路返回的*文本本身*不同，它报 unknown 而不是喊作弊——采样器改主意是允许的 |
| `reasoning-effort-billed` | 同样的文字，在不带 `reasoning_effort=none` 时不应明显更贵——那是单看每次答案的区间看不见的隐藏思维链 |
| `stream-replay-detected` | 两次高温流式采样不应是同一段录像；SSE 那条路可能在回放，而 JSON 那条路仍然诚实 |
| `context-cliff-measured` | 可选开启：`--claim-context 32768` 会让召回探针沿广告窗口往上走，报告 needle 开始回不来的那个尺寸 |

这些检查刻意**不做**的事：去问模型自己是哪个模型。自我申报的身份不是证据——小模型被问时会报一个大名字，而答对了也不能告诉你权重是什么。上面每一项都改为盯传输层和算术。当比较无从进行（只列了一个模型 id、没有声称的窗口）时报 `unknown`，而不是猜。

canary 那项最常让人意外：一个剥掉 `system` 角色的中间层，在日常使用中完全隐形，却会把它之上所有人设、格式指令和安全规则一并失效。

什么算通过、通过又不证明什么，见 [DISCLAIMER.md](DISCLAIMER.md)。简短版：通过意味着"这次跑里，那些廉价作弊手段不可观测"；needle 召回失败是一个该去问供应商的问题，不是作弊判决。

## agent 形状检查

框架依赖着没人写进规范的 wire 行为：流式 `tool_calls` 怎么编号、怎么合并，`tool_choice` 是否被遵守，一轮 tool 往返是否被接受，`json_schema` 是否真产出 JSON，reasoning 文本能否与答案分离，`usage` 存不存在，错误是否被作为错误上报。

| id | 它在问什么 |
|---|---|
| `models-list` | `GET /models` 给出可用的 id |
| `chat-basic` | 非流式返回字符串 content 和一个 `finish_reason` |
| `stream-deltas` | SSE 携带 `delta.content`、终结的 `finish_reason`，以及 `[DONE]` 哨兵 |
| `toolcall-index-contiguous` | 流式 `tool_calls[].index` 从 0 开始且连续 |
| `toolcall-args-parse` | 参数片段能重新拼成合法 JSON |
| `toolcall-no-content-leak` | 调用期间没有参数文本漏进 `content` |
| `parallel-tool-calls` | 并行调用全都到达，不只是第一个 |
| `tool-choice-required` | `tool_choice=required` 产出调用，而不是散文 |
| `tool-choice-none` | `tool_choice=none` 抑制调用 |
| `tool-roundtrip` | 带 `tool_call_id` 的 `role=tool` 消息被接受，回合继续 |
| `response-format-json-schema` | `json_schema` 返回可解析、符合 schema 的 JSON |
| `reasoning-separable` | reasoning 与答案可分离；`reasoning_effort=none` 会让它变短 |
| `usage-counts` | 两条路径都有 `usage`，且 `total == prompt + completion` |
| `error-semantics` | 未知模型是错误，不是一个带着空内容的 200——或者一个编造出来的答案 |
| `long-context-behaviour` | 长 prompt 要么被回答、要么带理由被拒，绝不静默返回空 |
| `unknown-field-tolerance` | 请求里多一个未知字段不应让服务端拒绝整个调用 |
| `image-part-accepted` | 带 `image_url` 元素的 `content` 数组能被传输层接受 |
| `max-tokens-respected` | `max_tokens` 确实约束了 completion，且上报的 usage 与之相符 |
| `stream-abort-visible` | 中途被撕裂的流会被报告，而不是当成一个短答案交付 |
| `truncation-signal` | 被 `max_tokens` 截断的补全应报 `finish_reason=length` |

runner 里目前一共 34 checks：上面 14 项中转站探针加这 20 项 agent 形状检查。

其中三条是在一个真实的本地端点上测到的失败——这一节就是因为它们才存在的：

> `error-semantics: http 200 and a fabricated answer for a model that cannot exist`
> `image-part-accepted: http 400 on a multimodal content array`
> `parallel-tool-calls: only one call came back`

你问那个服务器要一个不可能存在的模型，它兴高采烈地答了。于是你和模型之间的每一个 harness、代理、SDK 都会报告成功，而它对话的对象是你并没有选的那个——配置文件里一个拼写错误不会失败，它只是安静地换了一个模型来回答。这三件事在日常使用中全都看不见。

每个结果都带 `evidence`（决定这个判断的数字或短引用），失败时再附一行"下游会坏在哪里"。

`unknown` 是一等状态：它表示服务器没有走出那条路径，不表示通过。一个拒绝调用工具的模型，既不算合规也不算坏——它是未测过。假装不是这样，就是这类工具最终开始说谎的方式。

## 为什么这一层没人量过

基准测试（BFCL 那一系）量的是模型答得好不好。网关（new-api、LiteLLM）检查的是通道通不通、余额够不够。服务端项目在各自的孤岛上修自己的解析器。中间那道缝——**同一份有文档的 API，在不同主机上行为互不兼容**——只以用户报告的形式浮现：

- 某个网关把 `tool_calls[].index` 从 **1** 开始编号，于是每次工具调用都失败，报一个含糊的 "unknown error"（apache/maka PR #1971）
- 工具参数漏进 `message.content`，因为 chat template 把调用当文本吐了出来（MinimaxM2.7 修 template 的报告原话："这些失败不报错,模型只是生成 harness 解析不了的畸形输出"）
- 一次 tool-call 回归，用户在版本之间追了十个月（AstrBot #4585）
- 一个插件的工具调用失败后，消息队列永久阻塞（AstrBot #11040）
- 有些流式主机从不发送 `data: [DONE]`，于是客户端在等一个不存在的终止符

AstrBot 的源码证实了它那两条，也展示了"绕过去"从内部长什么样。4.29.4 里，一个抛异常的工具会被捕获并以 `error: <message>` 喂回模型，让循环继续转——那正是 #11040 要求的形态。而当 `function.arguments`  arrives 成畸形 JSON 时，解析器记一条错误然后替换成 `{}`（他们的代码在注释里就引了 #1454 和 #1359，说的正是这类传输损坏）。对话活下来了，工具带着空参数跑完。这是 harness 在吸收一个坏掉的传输层——模型至始至终没被告知它的参数被截断了。像 `toolcall-args-parse` 这样的检查存在的意义，就是让你在框架悄悄糊过去*之前*就知道。

这些都不是模型质量问题。它们在 agent 停摆之前全都隐形。

## 证明这个检查器真的在检查什么

`xray/mock-server.mjs` 带 34 个 profile：1 个合规对照、28 个植入的失败模式、5 个"诚实行为"对照（探针不得判它们有罪——主要是别名双胞胎和"重采样文本不同"那几类，审计反馈反复指的就是这类）。套件断言：对照必须通过全部 33 项 always-on 检查（34 减去可选的 context cliff），每个坏 profile 必须让**恰好它自己那一项**变红并给出点名缺陷的消息，而其他检查保持绿——因为一个把所有东西都判红的探测器等于什么都没探测到。

```sh
node tests/xray_test.mjs
node scripts/mutation-test.mjs   # 把检查器破坏 50 种方式，要求套件必须察觉
```

绿断言本身不证明一项检查能抓到东西——它们只证明今天通过。变异脚本取的是真实的语义翻转（阈值挪动、守卫删除、某个 mock profile 的缺陷被撤掉），一次只打到一个临时副本上，如果检查器被故意破坏而套件仍绿，它就失败。套件里有四条 unknown-path 断言，存在的唯一理由就是当初有变异体活了下来。

## 矩阵

`node xray/matrix.mjs --base-url … --model …` 会往 `docs/findings.md` 追加一条带日期的运行记录，把当时生效的检查数量与结果一起留下，好让各行之间可比；"这台主机 + 这个模型"的结果会累积，而不是在一个 issue 线程里蒸发。文件记录的是哪天、对着哪个端点量到的，未验证的条目标注为未验证。

## 边界与诚实

- 这个工具不能告诉你模型好不好。它告诉你传输层 behave 不 behave。
- 需要模型配合才能成立的检查（比如发出一次 tool call），在模型拒绝时报 `unknown`。把 prompt 措辞改成"任何模型都会调工具"不叫修复，那是另一次测量。
- 这里没有任何探测会在缺少你显式给出的 base URL 和 key 的情况下去打第三方付费服务，API key 也从不被打印或存储。
- 本地模型矩阵要在别人的真 GPU 上花时间；每条都写明何时、对着什么测的，因为不带日期的矩阵就是传闻。

## 运行环境

Node 18 或更新。完全零依赖——只用 `fetch`、`http` 和标准库。

## 许可

MIT。
