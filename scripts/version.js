// @ts-check

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const versionPath = path.join(root, 'VERSION');

function getGitHash() {
	return execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
}

/** 按 YY.MM.GitHash 生成版本号并写入 VERSION（版本号的唯一生成位置） */
function createVersion() {
	const now = new Date();
	const yy = String(now.getFullYear() % 100).padStart(2, '0');
	const mm = String(now.getMonth() + 1).padStart(2, '0');
	const version = `${yy}.${mm}.${getGitHash()}`;
	fs.writeFileSync(versionPath, `${version}\n`);
	return version;
}

/** 读取 VERSION；文件缺失或为空时重新生成 */
function readVersion() {
	if (!fs.existsSync(versionPath)) {
		return createVersion();
	}
	const version = fs.readFileSync(versionPath, 'utf8').trim();
	return version || createVersion();
}

module.exports = { createVersion, readVersion };

if (require.main === module) {
	console.log(createVersion());
}
