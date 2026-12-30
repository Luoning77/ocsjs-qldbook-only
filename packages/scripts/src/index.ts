import { Project } from 'easy-us';
import { CommonProject } from './projects/common';
import { BackgroundProject } from './projects/background';
import { QLDProject } from './projects/qld';

export * from '@ocsjs/core';
export { start, $elements, $store } from 'easy-us';
export { BackgroundProject } from './projects/background';
export { CommonProject } from './projects/common';
export { QLDProject } from './projects/qld';
export { RenderScript } from './render';
export { logoSvg } from './utils/ui';
export * as EasyUS from 'easy-us';

export function definedProjects(): Project[] {
	return [QLDProject, CommonProject, BackgroundProject];
}
