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

- 当前范围只有作业、自测和考试中的客观题。
- 视频、阅读、上传作品和讨论尚未实现。
- 提交前必须人工检查答案，脚本不调用平台进度接口，也不自动提交试卷。
- 项目基于 OCS 的 MIT 许可证代码继续分发，原始版权与许可声明保留在 `LICENSE` 中。
