# 青蓝云学习助手

基于 [OCS](https://github.com/ocsjs/ocsjs) 二改的青蓝云数字教材专用油猴脚本。

脚本只匹配 `qldbook.com`，不再包含其他网课平台入口。

## 当前功能

- 打开青蓝云教材右侧“作业”或“考试”汇总页。
- 自动枚举未完成任务并逐个打开。
- 支持单项选择、多项选择、判断和客观填空题的题库搜索与自动填充。
- 结果面板按页面真实答题状态同步，手动补充的答案也会计入已答数量。
- 每道题填充后等待人工检查、提交并关闭任务，不会自动提交。
- 上传作品、讨论等非客观题任务会跳过。

## 安装

1. 安装 ScriptCat 脚本猫或 Tampermonkey 油猴。
2. 导入构建产物 `release/qldbook.user.js`。
3. 在脚本面板的“通用 - 全局设置”中配置题库。
4. 打开青蓝云教材学习页，切换到右侧“作业”或“考试”。
5. 在“作业考试”面板点击“开始作业”或“开始考试”。

## 构建

```bash
pnpm install --registry=https://registry.npmmirror.com

printf 'BUILD_PATH="../release"\n' > scripts/.env
printf 'VITE_BUILD_PATH="../../release"\n' > packages/core/.env
printf 'VITE_BUILD_PATH="../../release"\n' > packages/scripts/.env

npm run tsc:check
npm run build
```

构建产物：

- `release/qldbook.user.js`
- `release/qldbook.meta.js`

## 说明

- 覆盖作业、考试、讨论三个栏目：作业/考试处理客观题（测验、自测、试卷），讨论按已有回复复制作答。
- 作业可开启自动提交（题目全部填满才提交）；考试打开试卷即自动作答，但不会自动提交。
- 视频、阅读、实训、上传作品类任务不在处理范围内。
- 脚本只操作页面元素，不调用平台进度接口；提交前建议人工核对答案。
- 本项目改用 MIT + No Capture License（MITNC-1.1），见 `LICENSE`；基于 OCS 的 MIT 代码继续分发，原始版权与许可声明保留在 `LICENSE-MIT-UPSTREAM`。
