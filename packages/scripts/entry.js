/* eslint-disable no-undef, max-len */
/// <reference path="./global.d.ts" />

// 环境检测
if (
	[
		'GM_getTab',
		'GM_saveTab',
		'GM_setValue',
		'GM_getValue',
		'unsafeWindow',
		'GM_listValues',
		'GM_deleteValue',
		'GM_notification',
		'GM_xmlhttpRequest',
		'GM_getResourceText',
		'GM_addValueChangeListener',
		'GM_removeValueChangeListener'
	].some((api) => typeof Reflect.get(globalThis, api) === 'undefined')
) {
	const open = confirm(
		`青蓝云学习助手不支持当前的脚本管理器（${GM_info.scriptHandler}）。` +
			'请安装“Scriptcat 脚本猫”或者“Tampermonkey 油猴”后重新导入脚本。'
	);

	if (open) {
		window.location.href = 'https://docs.ocsjs.com/docs/script';
	}
	return;
}

const { start, definedProjects, CommonProject, RenderScript, logoSvg } = OCS;

const infos = GM_info;

(function () {
	'use strict';

	const projects = definedProjects();

	// 运行脚本
	start({
		OCS_TYPE: 'main',
		projects: projects,
		renderConfig: {
			renderScript: RenderScript,
			styles: [STYLE],
			defaultPanelName: CommonProject.scripts.guide.namespace,
			title: `${logoSvg} 青蓝云学习助手 <span style="font-size: 12px; color: #969696;">v${infos.script.version}</span>`,
			edgeIcon: logoSvg,
			edgeIconVersion: infos.script.version
		},
		updatePage: ''
	});
})();
