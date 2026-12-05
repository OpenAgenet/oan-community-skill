<!-- Copyright (c) 2026 OpenAgenet contributors -->
<!--
Initial author: JINLIANG XU
Email: jlxufly@gmail.com
-->

# OAN社区Skill

[English](README.md) | [简体中文](README.zh-CN.md)

`oan-community-skill`是OpenAgenet（OAN）面向社区用户的智能体工作流包，帮助用户把智能体服务、Skill、MCP服务器和工具/API转换为`did:oan`资源注册，并通过可信语义发现查找资源。

该包位于`oan-sdk-ts`之上，提供面向使用者的引导式工作流。它把类型化协议操作与步骤提示、本地身份持久化、可恢复结果、CLI命令和Skill说明组合起来，使智能体或人工运营者无需手工拼接每个DID、摘要、证明和请求对象即可完成注册。

社区Skill既支持OAN官方服务，也支持显式配置的兼容节点。所选注册节点提供自身DID、授权域目录和当前规则，所选发现节点提供索引和查询能力；Skill不会自行创造网络授权，也不会在签名操作开始后静默切换到另一个节点。

资源所有者、开源维护者、小型开发团队、生态门户和智能体宿主都可使用同一软件包。底层应用可调用TypeScript API，人员可使用CLI，AI宿主可按`SKILL.md`执行，同时复用同一套经过测试的实现。

```powershell
npm install @openagenet/oan-community-skill
```

该包依赖`@openagenet/oan-sdk-ts`，同时包含TypeScript API、命令行工具、`SKILL.md`、宿主元数据和工作流参考材料。

## 当前能力

- 四类OAN资源的引导式注册；
- 自主管理、独立控制方和既有控制方授权三种流程；
- 本地身份创建、受保护保存、重试和版本更新；
- 注册VC获取、状态检查、吊销和重新颁发；
- 语义发现、精确DID查询、查询解释和生命周期检查；
- 官方优先或显式配置的第三方节点选择；
- 向身份运行时交接受保护调用和双向身份核验；
- 通过本地认证身份运行时执行VP请求与出示；
- Ed25519、SM2和ML-DSA-44兼容；
- CLI、TypeScript API和智能体Skill三种使用方式。

注册辅助既可读取结构化元数据，也可读取普通Markdown。Skill提取候选资源，指出缺失的权威信息和描述质量问题，查询当前授权域目录并生成可审查草稿。最终化过程创建或复用本地身份，计算当前协议绑定，增加资源证明和可选控制方证明，提交请求，并保存回执与身份材料供以后更新。

控制方流程完整区分独立注册的控制方和被管理资源。资源始终拥有自己的资源身份和签名密钥，控制方只提供用于管理权限的显式授权证明。Skill会检查声明的控制方、本地身份记录、注册节点索引和注册材料是否描述同一关系。

发现辅助支持精确资源查询、有界列表、语义查询构造、查询解释、生命周期轮询和当前凭证状态。它可以规范化能力标签和筛选条件，但端点、许可证、维护者、授权域等可外部核验事实仍由资源所有者负责。

凭证生命周期流程按照注册节点访问策略取得当前注册VC，检查状态，请求吊销，跟踪投递并取得替换凭证。本地记录明确区分当前和归档凭证，后续VP及受保护调用不会静默复用已经吊销的材料。

身份交接允许受信任本地身份运行时导入身份和凭证引用，而不向Skill宿主暴露私钥。之后Skill可以请求双向核验，创建或回答VP请求，解释绑定回执，并通过宿主配置路由执行可选的受保护调用。未配置身份运行时时，注册和发现仍可独立使用。

作为可分发Skill，npm包同时包含实现代码、`SKILL.md`、宿主元数据、参考指南和CLI脚本，使说明与可执行行为共同版本化，并在支持的智能体宿主之间复现社区工作流。

## 典型流程

1. 读取或编写资源说明；
2. 使用`draftRegistrationFromResourceDescription()`生成可审查草稿；
3. 补齐缺少的资源类型、端点、授权域和能力标签；
4. 使用`registerFromResourceDescription()`或`register()`提交；
5. 使用`discover()`或`lifecycle()`确认发布和发现状态。

结构化材料可直接注册；信息不足时，返回结果会给出`missingInputs`、`qualityIssues`和后续操作建议。

## 三种注册方式

1. **资源自主管理**：资源创建自己的OAN身份并签名；
2. **注册独立控制方**：个人或组织先注册控制方身份；
3. **由既有控制方管理资源**：资源仍使用自己的DID和密钥，由已注册控制方签署授权证明。

控制方不替代资源的业务签名身份。注册后应妥善保存本地身份目录中的私钥、DID文档、注册VC和回执。

## CLI

```powershell
npm ci
npm run build
node scripts/oan-community.mjs --help
node scripts/oan-community.mjs domains --output domains.json
```

资源说明草稿与注册：

```powershell
node scripts/oan-community.mjs draft --description resource.md --input metadata.json --output draft.json
node scripts/oan-community.mjs register --input draft.json --output receipt.json
```

完整命令、第三方节点配置和恢复流程见[`references/community-workflows.md`](references/community-workflows.md)。

## 身份运行时与VP

社区Skill可以通过受信任的本地`CommunityPresentationBackend`执行能力协商、VP请求、凭证出示和结果解释。Skill只传递公开意图和不透明引用，完整VC、VP、挑战、证明和私钥保留在身份运行时中。

未配置身份运行时时，资源注册与发现仍可独立使用。详细流程见[`references/identity-verification.md`](references/identity-verification.md)和[`references/runtime-handoff.md`](references/runtime-handoff.md)。

## 开发与测试

```powershell
npm ci
npm run typecheck
npm run build
npm test
```

## 许可证

本仓采用`Apache-2.0`许可证。
