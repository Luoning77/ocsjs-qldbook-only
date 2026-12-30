import { isJudgementOptions, OCSWorker, QuestionTypes, WorkContext, WorkResult } from '@ocsjs/core';
import { $message, $qsa, $qs, $ui, h, Project, Script } from 'easy-us';
import {
	answerWrapperEmptyWarning,
	createCommonAnswerer,
	extractTextWithImages,
	simplifyWorkResult
} from '../utils/work';
import { CommonWorkOptions } from '../utils';
import { waitFor, waitForElement } from '../utils/study';
import { $console, BackgroundProject } from './background';
import { CommonEvents, CommonProject } from './common';

type TaskKind = 'work' | 'exam';
type TaskResult = 'completed' | 'skipped' | 'cancelled';

interface QldTask {
	card: HTMLElement;
	title: string;
	chapter: string;
	ordinal: number;
	kind: TaskKind;
}

interface PanelRefs {
	statusEl?: HTMLElement;
	startButton?: HTMLInputElement;
	stopButton?: HTMLInputElement;
	timer?: ReturnType<typeof setInterval>;
}

const state = {
	running: false,
	runningKind: undefined as TaskKind | undefined,
	cancelled: false,
	status: { work: '', exam: '' } as Record<TaskKind, string>,
	statusMode: { work: 'section', exam: 'section' } as Record<TaskKind, 'section' | 'job'>,
	panels: { work: {} as PanelRefs, exam: {} as PanelRefs },
	resultPanels: { work: undefined, exam: undefined } as Record<TaskKind, HTMLElement | undefined>,
	currentWorker: undefined as OCSWorker<any> | undefined,
	detectedKind: undefined as TaskKind | undefined,
	examWatcher: undefined as ReturnType<typeof setInterval> | undefined
};

const selectors = {
	taskTab: (kind: TaskKind) =>
		kind === 'work' ? '.list-s > .list:has(.icon-l-work)' : '.list-s > .list:has(.icon-l-exam)',
	taskMain: (kind: TaskKind) => (kind === 'work' ? '.reader-main.ReaderWork' : '.reader-main.ReaderExam'),
	taskCard: '.card-info',
	taskTitle: '.work-title',
	taskCheckbox: '.work-checkbox input',
	taskAction: '.work-btns',
	chapterTitle: '.card-title',
	dialog: '.el-dialog.my-dialog',
	dialogClose: '.my-header .close',
	paperFrame: 'iframe[src*="/paper/index.html"]',
	questionRoot: 'li[id^="question"]',
	questionTitle: '.ques-title',
	questionOptions: '.options > li',
	blankInput:
		'.objective-blanks .el-input__inner, .objective-blanks textarea, .objective-blanks [contenteditable="true"], .ques-content input[type="text"], .ques-content textarea'
};

function isVisible(element: HTMLElement) {
	return element.isConnected && element.getBoundingClientRect().width > 0;
}

function getTaskMain(kind: TaskKind) {
	return $qsa<HTMLElement>(selectors.taskMain(kind)).find(isVisible);
}

function getPaperFrame() {
	return $qsa<HTMLIFrameElement>('iframe').find((frame) => {
		const src = frame.getAttribute('src') || '';
		return src.includes('/paper/index.html') && frame.getBoundingClientRect().width > 0;
	});
}

function getVisibleDialog() {
	const dialog = $qsa<HTMLElement>(selectors.dialog).find(isVisible);
	if (dialog) {
		return dialog;
	}
	const frame = getPaperFrame();
	if (!frame) {
		return undefined;
	}
	return (
		(frame.closest('.el-overlay') as HTMLElement | null) ||
		(frame.closest('.el-dialog') as HTMLElement | null) ||
		(frame.parentElement as HTMLElement | null) ||
		undefined
	);
}

function getTaskTitle(card: HTMLElement) {
	return ($qs(card, selectors.taskTitle)?.textContent || '').trim();
}

function getTaskChapter(card: HTMLElement) {
	return (card.closest('.card-list')?.querySelector(selectors.chapterTitle)?.textContent || '').trim();
}

function findTaskCard(task: QldTask) {
	const main = getTaskMain(task.kind);
	if (task.card.isConnected && (!main || main.contains(task.card))) {
		return task.card;
	}
	if (!main) {
		return undefined;
	}
	return $qsa<HTMLElement>(main, selectors.taskCard)
		.filter((card) => getTaskChapter(card) === task.chapter && getTaskTitle(card) === task.title)
		.at(task.ordinal);
}

const KIND_LABEL: Record<TaskKind, string> = { work: '作业', exam: '考试' };

function detectKind(): TaskKind | undefined {
	const examVisible = Boolean(getTaskMain('exam'));
	const workVisible = Boolean(getTaskMain('work'));
	if (examVisible && !workVisible) {
		return 'exam';
	}
	if (workVisible && !examVisible) {
		return 'work';
	}
	if (examVisible && workVisible) {
		return routeKind() ?? 'exam';
	}
	return routeKind();
}

function routeKind(): TaskKind | undefined {
	if (/#\/reader\/[^/]+\/exam/.test(location.hash)) {
		return 'exam';
	}
	if (/#\/reader\/[^/]+\/work/.test(location.hash)) {
		return 'work';
	}
	return undefined;
}

function describeSection(kind: TaskKind) {
	const detected = detectKind();
	if (detected !== kind) {
		return `当前不在「${KIND_LABEL[kind]}」栏目，点击开始会自动切换过去。`;
	}
	const main = getTaskMain(kind);
	const total = main ? $qsa(main, selectors.taskCard).length : 0;
	const undone = main
		? $qsa(main, selectors.taskCard).filter((card) => {
				const checkbox = $qs<HTMLInputElement>(card, selectors.taskCheckbox);
				const action = $qs<HTMLElement>(card, selectors.taskAction)?.textContent?.trim();
				return checkbox && !checkbox.checked && action === '去完成';
		  }).length
		: 0;
	return `已识别「${KIND_LABEL[kind]}」栏目：共 ${total} 个任务，其中 ${undone} 个待完成。`;
}

function updateStatus(kind: TaskKind, status: string, mode: 'section' | 'job' = 'job') {
	state.status[kind] = status;
	state.statusMode[kind] = mode;
	const el = state.panels[kind].statusEl;
	if (el?.isConnected) {
		el.textContent = status;
	}
}

function updateControls() {
	for (const kind of ['work', 'exam'] as TaskKind[]) {
		const refs = state.panels[kind];
		if (refs.startButton) {
			refs.startButton.disabled = state.running;
		}
		if (refs.stopButton) {
			refs.stopButton.style.display = state.running && state.runningKind === kind ? 'inline-flex' : 'none';
		}
	}
}

function getResultsPanel(kind: TaskKind) {
	if (!state.resultPanels[kind]) {
		state.resultPanels[kind] = CommonProject.scripts.workResults.methods.createWorkResultsPanel();
	}
	return state.resultPanels[kind]!;
}

async function activateTaskMain(kind: TaskKind) {
	if (!getTaskMain(kind)) {
		const tab = await waitForElement(selectors.taskTab(kind), {
			timeout_seconds: 10,
			timeout_message: '未找到青蓝云作业或考试入口，请确认已进入教材学习页面。'
		});
		tab!.click();
		await waitForElement(selectors.taskMain(kind), {
			timeout_seconds: 15,
			timeout_message: '等待青蓝云任务列表加载超时。'
		});
	}
	await waitFor(
		() => {
			const current = getTaskMain(kind);
			return current && $qsa(current, selectors.taskCard).length > 0 ? current : false;
		},
		{ timeout_seconds: 20, timeout_message: '等待青蓝云任务卡片加载超时。' }
	);
	return getTaskMain(kind)!;
}

function collectTasks(kind: TaskKind) {
	const main = getTaskMain(kind);
	if (!main) {
		return [];
	}
	const counters = new Map<string, number>();
	return $qsa<HTMLElement>(main, selectors.taskCard)
		.filter((card) => {
			const checkbox = $qs<HTMLInputElement>(card, selectors.taskCheckbox);
			const action = $qs<HTMLElement>(card, selectors.taskAction)?.textContent?.trim();
			if (!checkbox || checkbox.checked || action !== '去完成') {
				return false;
			}
			return true;
		})
		.map((card) => {
			const title = getTaskTitle(card);
			const chapter = getTaskChapter(card);
			const key = `${chapter}\u0000${title}`;
			const ordinal = counters.get(key) || 0;
			counters.set(key, ordinal + 1);
			return { card, title, chapter, ordinal, kind };
		});
}

function normalizeTitle(titles: (HTMLElement | null)[]) {
	return titles
		.filter(Boolean)
		.map((title) => extractTextWithImages(title!).text.replace(/\s+/g, ' ').trim())
		.filter(Boolean)
		.join(' ')
		.replace(/^\s*\d+\s*[.．、]\s*/, '');
}

function optionText(option: HTMLElement) {
	return extractTextWithImages(option).text.replace(/\s+/g, ' ').trim();
}

function resolveQuestionType(ctx: WorkContext<any>): QuestionTypes {
	if ($qs(ctx.root, selectors.blankInput)) {
		return 'completion';
	}
	const checkboxCount = $qsa(ctx.root, 'input[type="checkbox"]').length;
	if (checkboxCount > 0) {
		return 'multiple';
	}
	const radioCount = $qsa(ctx.root, 'input[type="radio"]').length;
	if (radioCount > 0) {
		const options = (ctx.elements.options || []).filter(Boolean) as HTMLElement[];
		return isJudgementOptions(options.map(optionText)) ? 'judgement' : 'single';
	}
	return undefined;
}

function getQuestionRoots(doc: Document) {
	return $qsa<HTMLElement>(doc, selectors.questionRoot).filter((root) => $qs(root, selectors.questionTitle));
}

function fillInput(input: HTMLInputElement | HTMLTextAreaElement, answer: string) {
	if (input.value === answer) {
		return;
	}
	input.value = answer;
	input.dispatchEvent(new Event('input', { bubbles: true }));
	input.dispatchEvent(new Event('change', { bubbles: true }));
}

function sleep(ms: number) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function getReviewAnswer(root: HTMLElement) {
	const text = (root.textContent || '').replace(/\s+/g, ' ');
	const match = text.match(/【我的答案】\s*([^【]*)/);
	if (!match) {
		return undefined;
	}
	const answer = match[1].trim();
	return /^(未作答|未答|未填写|无|—|-)?$/.test(answer) ? '' : answer;
}

function hasBlankValue(root: HTMLElement) {
	return $qsa<HTMLElement>(
		root,
		'.objective-blanks input, .objective-blanks textarea, .objective-blanks [contenteditable="true"], input[type="text"], textarea, [contenteditable="true"]'
	).some((element) => {
		if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
			return element.value.trim().length > 0;
		}
		return (element.textContent || '').trim().length > 0;
	});
}

function selectInput(input: HTMLInputElement) {
	if (input.checked) {
		return;
	}
	const label = input.closest('label');
	if (label) {
		label.click();
	}
	if (!input.checked) {
		input.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
	}
	if (!input.checked) {
		input.checked = true;
		input.dispatchEvent(new Event('change', { bubbles: true }));
	}
}

function applyAnswer(type: QuestionTypes, answer: string, option: HTMLElement) {
	if (type === 'single' || type === 'multiple' || type === 'judgement') {
		const input = option.querySelector<HTMLInputElement>('input');
		if (input) {
			selectInput(input);
		}
	} else if (type === 'completion' && answer.trim()) {
		const input =
			option instanceof HTMLInputElement || option instanceof HTMLTextAreaElement
				? option
				: option.querySelector<HTMLInputElement | HTMLTextAreaElement>('input, textarea');
		if (input) {
			fillInput(input, answer.trim());
		}
	}
}

const appliedAnswers = new WeakMap<HTMLElement, { type: QuestionTypes; answer: string; option: HTMLElement }>();
const repairedRoots = new WeakSet<HTMLElement>();

async function repairUnappliedAnswer(root: HTMLElement) {
	const applied = appliedAnswers.get(root);
	if (!applied || repairedRoots.has(root)) {
		return false;
	}
	repairedRoots.add(root);
	applyAnswer(applied.type, applied.answer, applied.option);
	await sleep(300);
	return isQuestionAnswered(root);
}

function isQuestionAnswered(root: HTMLElement) {
	const review = getReviewAnswer(root);
	if (review !== undefined) {
		return review.length > 0;
	}
	if ($qs(root, 'input[type="radio"]:checked, input[type="checkbox"]:checked, .options .is-checked')) {
		return true;
	}
	return hasBlankValue(root);
}

function isPaperSubmitted(doc: Document) {
	if (doc.querySelector('.my-answer')) {
		return true;
	}
	const buttons = Array.from(doc.querySelectorAll('.btns button'));
	if (buttons.some((button) => (button.textContent || '').includes('提交'))) {
		return false;
	}
	return /查看解析|正确答案/.test(doc.body?.textContent || '');
}

async function reconcileAnsweredResults(results: WorkResult<any>[], roots?: HTMLElement[], doc?: Document) {
	const liveRoots = doc ? getQuestionRoots(doc) : [];
	const aligned = liveRoots.length === results.length ? liveRoots : undefined;
	let finished = 0;
	for (let index = 0; index < results.length; index++) {
		const result = results[index];
		const root = aligned?.[index] || result.ctx?.root || roots?.[index];
		if (!root) {
			if (result.result?.finish === true) {
				finished++;
			}
			continue;
		}
		const answered = isQuestionAnswered(root);
		const answeredNow = answered || (await repairUnappliedAnswer(root));
		if (answeredNow) {
			finished++;
		}
		if ((result.result?.finish === true) !== answeredNow) {
			result.result = { ...(result.result || {}), finish: answeredNow };
			await CommonProject.scripts.workResults.methods.update(index, simplifyWorkResult(result, normalizeTitle, index));
		}
	}
	return finished;
}

function normalizeAnswerText(text: string) {
	return text
		.replace(/\s+/g, '')
		.replace(/[．.、,，;；:：()（）[\]]/g, '')
		.toUpperCase();
}

function pickOption(options: HTMLElement[], index: number) {
	const option = options[index];
	const input = option?.querySelector<HTMLInputElement>('input');
	if (!input) {
		return false;
	}
	selectInput(input);
	return true;
}

function tryFallbackAnswer(root: HTMLElement, searchInfos: { results: { answer?: string }[] }[]) {
	const options = $qsa<HTMLElement>(root, selectors.questionOptions);
	const radios = $qsa<HTMLInputElement>(root, '.options input[type="radio"]');
	if (radios.length < 2 || options.length !== radios.length) {
		return false;
	}
	const texts = options.map((option) => normalizeAnswerText(optionText(option)));
	const answers = searchInfos
		.flatMap((info) => info.results.map((item) => String(item.answer || '').trim()))
		.filter(Boolean);
	for (const answer of answers) {
		const letters = answer.replace(/[^A-Za-z]/g, '').toUpperCase();
		if (letters.length === 1 && letters >= 'A' && letters <= 'H') {
			if (pickOption(options, letters.charCodeAt(0) - 65)) {
				return true;
			}
			continue;
		}
		const normalized = normalizeAnswerText(answer);
		if (/^(正确|对|是|T|TRUE)$/.test(normalized)) {
			const index = texts.findIndex((text) => /正确|对|是/.test(text));
			if (index >= 0 && pickOption(options, index)) {
				return true;
			}
		} else if (/^(错误|错|否|F|FALSE)$/.test(normalized)) {
			const index = texts.findIndex((text) => /错误|错|否/.test(text));
			if (index >= 0 && pickOption(options, index)) {
				return true;
			}
		}
	}
	return false;
}

async function publishResults(results: WorkResult<any>[], roots: HTMLElement[], doc?: Document) {
	const liveRoots = doc ? getQuestionRoots(doc) : [];
	const aligned = liveRoots.length === results.length ? liveRoots : undefined;
	let finished = 0;
	for (let index = 0; index < results.length; index++) {
		const result = results[index];
		const root = aligned?.[index] || result.ctx?.root || roots?.[index];
		let answered = root ? isQuestionAnswered(root) : result.result?.finish === true;
		if (!answered && root) {
			const infos = result.ctx?.searchInfos || [];
			if (infos.length > 0 && tryFallbackAnswer(root, infos)) {
				await sleep(150);
				answered = isQuestionAnswered(root);
			}
		}
		if (answered) {
			finished++;
		}
		result.requested = true;
		result.resolved = true;
		result.searching = false;
		result.result = { ...(result.result || {}), finish: answered };
		if (!answered && !result.error) {
			result.error = '未匹配到可用答案，请手动作答';
		}
		await CommonProject.scripts.workResults.methods.update(index, simplifyWorkResult(result, normalizeTitle, index));
	}
	return finished;
}

async function waitForTaskFinished(
	task: QldTask,
	dialog: HTMLElement,
	frame: HTMLIFrameElement,
	results: WorkResult<any>[],
	roots: HTMLElement[]
) {
	const cardCompleted = () => {
		const card = findTaskCard(task);
		return Boolean(card && $qs<HTMLInputElement>(card, selectors.taskCheckbox)?.checked);
	};
	while (!state.cancelled) {
		const doc = frame.contentDocument;
		if (!dialog.isConnected || !isVisible(dialog)) {
			await reconcileAnsweredResults(results, roots, doc || undefined);
			return 'closed' as const;
		}
		if ((doc && isPaperSubmitted(doc)) || cardCompleted()) {
			await reconcileAnsweredResults(results, roots, doc || undefined);
			return 'submitted' as const;
		}
		await reconcileAnsweredResults(results, roots, doc || undefined);
		await sleep(1000);
	}
	return 'cancelled' as const;
}

function createWorker(workOptions: CommonWorkOptions, roots: HTMLElement[]) {
	return new OCSWorker({
		root: roots,
		elements: {
			titles: (root) => $qsa<HTMLElement>(root as HTMLElement, selectors.questionTitle),
			options: (root) => {
				const rootElement = root as HTMLElement;
				const options = $qsa<HTMLElement>(rootElement, selectors.questionOptions);
				return options.length ? options : $qsa<HTMLElement>(rootElement, selectors.blankInput);
			}
		},
		thread: workOptions.thread,
		answerSeparators: workOptions.answerSeparators.split(',').map((separator) => separator.trim()),
		answerer: createCommonAnswerer({
			titleTransform: (elements) => normalizeTitle(elements.titles || []),
			optionsTransform: (elements, ctx) => {
				if (ctx.type === 'completion') {
					return { text: '', cacheOptions: [] };
				}
				const results = (ctx.elements.options || [])
					.filter((option: HTMLElement | null): option is HTMLElement => Boolean(option))
					.map((option) => extractTextWithImages(option));
				return {
					text: results.map((result: { text: string }) => result.text).join('\n'),
					cacheOptions: results.map((result: { text: string }) => result.text),
					images: results.flatMap((result: { images: string[] }) => result.images)
				};
			},
			answererWrappers: workOptions.answererWrappers,
			period: workOptions.period
		}),
		work: {
			type: (ctx) => resolveQuestionType(ctx),
			optionText,
			handler(type, answer, option, ctx) {
				applyAnswer(type, answer, option);
				if (ctx?.root) {
					appliedAnswers.set(ctx.root, { type, answer, option });
				}
			}
		},
		async onResultsInit(_current, _index, results) {
			await CommonProject.scripts.workResults.methods.fillAll(
				results.map((result, index) => simplifyWorkResult(result, normalizeTitle, index))
			);
		},
		async onResultsUpdate(current, index) {
			await CommonProject.scripts.workResults.methods.update(index, simplifyWorkResult(current, normalizeTitle, index));
		}
	});
}

function closeDialog(dialog: HTMLElement) {
	const close =
		$qs<HTMLElement>(dialog, selectors.dialogClose) ||
		$qs<HTMLElement>(dialog, '.el-dialog__headerbtn, .el-dialog__header .el-icon-close');
	close?.click();
}

async function closeDialogAndWait(dialog: HTMLElement) {
	closeDialog(dialog);
	await waitFor(() => !dialog.isConnected || !isVisible(dialog), { timeout_seconds: 5 }).catch(() => undefined);
}

function getDialogTitle(dialog: HTMLElement) {
	const name = (dialog.querySelector('.my-header .name')?.textContent || '').trim();
	if (name) {
		return name;
	}
	const title = (dialog.querySelector('.el-dialog__title')?.textContent || '').trim();
	if (title) {
		return title;
	}
	const frame = getPaperFrame();
	const src = frame?.getAttribute('src') || '';
	const taskId = src.match(/taskId=(\d+)/);
	return taskId ? `task-${taskId[1]}` : '';
}

async function openTask(task: QldTask) {
	const current = getVisibleDialog();
	if (current && getDialogTitle(current) === task.title) {
		return current;
	}
	const card = findTaskCard(task);
	if (!card) {
		throw new Error(`未找到任务：${task.title}`);
	}
	const action = $qs<HTMLElement>(card, selectors.taskAction);
	if (!action || action.textContent?.trim() !== '去完成') {
		throw new Error(`任务状态已变化：${task.title}`);
	}
	card.scrollIntoView({ block: 'center' });
	action.click();
	return (await waitFor(() => getVisibleDialog(), {
		timeout_seconds: 15,
		timeout_message: `打开任务超时：${task.title}`
	}))!;
}

async function waitForTaskCompleted(task: QldTask) {
	await waitFor(
		() => {
			const card = findTaskCard(task);
			return card && $qs<HTMLInputElement>(card, selectors.taskCheckbox)?.checked;
		},
		{ timeout_seconds: 15, timeout_message: `未检测到任务完成状态：${task.title}` }
	);
}

async function confirmTaskCompleted(task: QldTask) {
	try {
		await waitForTaskCompleted(task);
		return true;
	} catch {
		$message.warn({ content: `任务列表未刷新完成状态：${task.title}，脚本已继续下一项。`, duration: 8 });
		return false;
	}
}

function findConfirmButton(frame: HTMLIFrameElement) {
	for (const doc of [frame.contentDocument, document]) {
		if (!doc) {
			continue;
		}
		const boxes = $qsa<HTMLElement>(doc, '.el-message-box, .el-message-box__wrapper').filter(isVisible);
		for (const box of boxes) {
			const ok = $qsa<HTMLElement>(box, '.el-message-box__btns .el-button--primary, .el-message-box__btns button').find(
				(item) => /确定|确认|继续/.test((item.textContent || '').trim())
			);
			if (ok) {
				return ok;
			}
		}
	}
	return undefined;
}

async function submitPaper(dialog: HTMLElement, frame: HTMLIFrameElement) {
	const doc = frame.contentDocument;
	if (!doc) {
		return false;
	}
	const button = Array.from(doc.querySelectorAll<HTMLElement>('.btns button')).find((item) =>
		(item.textContent || '').includes('提交')
	);
	if (!button) {
		return false;
	}
	button.click();
	for (let attempt = 0; attempt < 30; attempt++) {
		await sleep(500);
		const current = frame.contentDocument;
		if (current && isPaperSubmitted(current)) {
			return true;
		}
		if (!dialog.isConnected || !isVisible(dialog)) {
			return true;
		}
		findConfirmButton(frame)?.click();
	}
	return false;
}

async function processTask(task: QldTask, workOptions: CommonWorkOptions): Promise<TaskResult> {
	updateStatus(task.kind, `正在打开：${task.title}`);
	$console.log(`打开任务：${task.title}`);
	const dialog = await openTask(task);
	return fillTaskDialog(task, dialog, workOptions);
}

async function fillTaskDialog(task: QldTask, dialog: HTMLElement, workOptions: CommonWorkOptions): Promise<TaskResult> {
	const kind = task.kind;
	const frame = await waitFor(
		() => {
			const iframe = $qs<HTMLIFrameElement>(dialog, selectors.paperFrame);
			return iframe && iframe.contentDocument ? iframe : false;
		},
		{ timeout_seconds: 20 }
	).catch(() => undefined);
	if (!frame) {
		await closeDialogAndWait(dialog);
		updateStatus(kind, `已跳过非客观题任务：${task.title}`);
		return 'skipped';
	}
	const roots = await waitFor(
		() => {
			const doc = frame.contentDocument;
			if (!doc) {
				return false;
			}
			const questions = getQuestionRoots(doc);
			return questions.length ? questions : false;
		},
		{ timeout_seconds: 30, check_period_ms: 300, timeout_message: '等待题目加载超时。' }
	).catch(() => undefined);
	if (!roots) {
		await closeDialogAndWait(dialog);
		updateStatus(kind, `未识别到题目，已跳过：${task.title}`);
		return 'skipped';
	}
	if (frame.contentDocument && isPaperSubmitted(frame.contentDocument)) {
		updateStatus(kind, `这份试卷已提交，跳过：${task.title}`);
		return 'skipped';
	}
	CommonProject.scripts.workResults.methods.init();
	CommonEvents.emitWorkerStateChange('start');
	const worker = createWorker(workOptions, roots);
	state.currentWorker = worker;
	updateStatus(kind, `正在答题：${task.title}（${roots.length} 题）`);
	let results: WorkResult<any>[] = [];
	try {
		results = await worker.doWork({ enable_debug: BackgroundProject.scripts.dev.cfg.enable_answerer_debug });
	} catch (error) {
		if (!state.cancelled) {
			throw error;
		}
	} finally {
		worker.emit(state.cancelled ? 'close' : 'done');
		CommonEvents.emitWorkerStateChange(state.cancelled ? 'close' : 'done');
		state.currentWorker = undefined;
	}
	if (state.cancelled) {
		return 'cancelled';
	}
	const finished = await publishResults(results, roots, frame.contentDocument ?? undefined);
	$console.log(`填充完成：${task.title} ${finished}/${results.length}`);
	const missed = results.filter((item) => item.result?.finish !== true).length;
	const missing = results.length - finished;
	const autoSubmit = kind === 'work' && Boolean(QLDProject.scripts.work.cfg.autoSubmit);
	if (missing === 0 && autoSubmit) {
		updateStatus(kind, `已填满 ${finished}/${results.length} 题：${task.title}，正在自动提交…`);
		const submitted = await submitPaper(dialog, frame);
		if (!submitted) {
			$message.warn({ content: `${task.title} 自动提交未成功，请手动提交。`, duration: 10 });
			updateStatus(kind, `自动提交失败，请手动提交：${task.title}`);
		}
	} else {
		const missedIndexes = results
			.map((item, index) => ({ finish: item.result?.finish, index: index + 1 }))
			.filter((item) => item.finish !== true)
			.map((item) => item.index);
		updateStatus(
			kind,
			`已填充 ${finished}/${results.length} 题：${task.title}。${
				missedIndexes.length > 0
					? `未填上第 ${missedIndexes.join('、')} 题（共 ${missed} 题），请手动补充后再提交。`
					: '请人工检查后提交。'
			}提交后脚本会自动关闭弹窗并继续。`
		);
		$message.success({ content: `${task.title} 已完成填充，请检查后手动提交。`, duration: 10 });
	}
	const outcome = await waitForTaskFinished(task, dialog, frame, results, roots);
	if (state.cancelled || outcome === 'cancelled') {
		return 'cancelled';
	}
	await closeDialogAndWait(dialog);
	if (outcome !== 'submitted') {
		updateStatus(kind, `已退出未提交：${task.title}`);
		return 'skipped';
	}
	if (findTaskCard(task)) {
		await confirmTaskCompleted(task);
	}
	updateStatus(kind, `任务已完成：${task.title}`);
	return 'completed';
}

async function runBatch(script: Script, kind: TaskKind) {
	if (state.running || discuss.running) {
		return;
	}
	const openedDialog = getVisibleDialog();
	if (openedDialog && detectKind() !== kind) {
		$message.warn('请先关闭当前任务弹窗，再开始批量处理。');
		return;
	}
	const workOptions = CommonProject.scripts.settings.methods.getWorkOptions();
	if (workOptions.answererWrappers.length === 0) {
		answerWrapperEmptyWarning(0);
		return;
	}
	state.running = true;
	state.runningKind = kind;
	state.cancelled = false;
	CommonProject.scripts.workResults.methods.init();
	updateControls();
	try {
		BackgroundProject.scripts.render.methods.pin(script);
		if (openedDialog) {
			await fillTaskDialog(createOpenPaperTask(openedDialog, kind), openedDialog, workOptions);
			if (state.cancelled) {
				return;
			}
		}
		await activateTaskMain(kind);
		const tasks = pickTasks(kind);
		$console.log(`${KIND_LABEL[kind]}：识别到 ${tasks.length} 个待完成的任务`);
		if (tasks.length === 0) {
			updateStatus(kind, `没有检测到未完成的${KIND_LABEL[kind]}任务。`);
			return;
		}
		let completed = 0;
		let skipped = 0;
		let failures = 0;
		for (let index = 0; index < tasks.length; index++) {
			if (state.cancelled) {
				break;
			}
			const task = tasks[index];
			updateStatus(kind, `进度 ${index + 1}/${tasks.length}：${task.title}`);
			let result: TaskResult = 'skipped';
			try {
				result = await processTask(task, workOptions);
				failures = 0;
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				failures++;
				skipped++;
				updateStatus(kind, `已跳过异常任务（${failures}）：${task.title} - ${message}`);
				$message.warn({ content: `${task.title} 处理失败：${message}`, duration: 8 });
				$console.error(`任务失败：${task.title} - ${message}`);
				if (failures >= 3) {
					throw error;
				}
			}
			if (result === 'completed') {
				completed++;
			} else if (result === 'skipped') {
				if (failures === 0) {
					skipped++;
				}
			} else {
				break;
			}
		}
		updateStatus(
			kind,
			state.cancelled
				? `已停止，本次完成 ${completed} 个任务。`
				: `处理结束：完成 ${completed} 个，跳过 ${skipped} 个。`
		);
		$console.log(`${KIND_LABEL[kind]}处理结束：完成 ${completed}，跳过 ${skipped}`);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		updateStatus(kind, `处理失败：${message}`);
		$message.error({ content: message, duration: 0 });
	} finally {
		state.running = false;
		state.runningKind = undefined;
		state.cancelled = false;
		state.currentWorker = undefined;
		updateControls();
		setTimeout(() => {
			state.statusMode[kind] = 'section';
			refreshSectionStatus(kind);
		}, 15000);
	}
}

function refreshSectionStatus(kind: TaskKind) {
	if (state.running || state.statusMode[kind] !== 'section') {
		return;
	}
	const el = state.panels[kind].statusEl;
	if (!el?.isConnected) {
		clearInterval(state.panels[kind].timer);
		return;
	}
	updateStatus(kind, describeSection(kind), 'section');
}

function pickTasks(kind: TaskKind) {
	return collectTasks(kind).filter((task) => !/(上传作品|并上传|上传任务|讨论)/.test(task.title));
}

const handledDialogs = new WeakSet<Element>();

function createOpenPaperTask(dialog: HTMLElement, kind: TaskKind): QldTask {
	return { card: dialog, title: getDialogTitle(dialog) || '当前试卷', chapter: '', ordinal: 0, kind };
}

async function autoFillOpenExam() {
	if (state.running || discuss.running || !QLDProject.scripts.exam.cfg.autoFill) {
		return;
	}
	const frame = getPaperFrame();
	if (!frame) {
		return;
	}
	const dialog = getVisibleDialog();
	if (!dialog || handledDialogs.has(frame)) {
		return;
	}
	const doc = frame.contentDocument;
	if (!doc) {
		return;
	}
	const roots = getQuestionRoots(doc);
	if (roots.length === 0 || isPaperSubmitted(doc)) {
		return;
	}
	handledDialogs.add(frame);
	const answered = roots.filter((root) => isQuestionAnswered(root)).length;
	if (answered > 0) {
		updateStatus('exam', `这场考试已有 ${answered} 题作答，已跳过自动答题。`, 'section');
		return;
	}
	const workOptions = CommonProject.scripts.settings.methods.getWorkOptions();
	if (workOptions.answererWrappers.length === 0) {
		updateStatus('exam', '未配置题库，无法自动答题。', 'section');
		return;
	}
	state.running = true;
	state.runningKind = 'exam';
	state.cancelled = false;
	state.detectedKind = 'exam';
	updateControls();
	try {
		await fillTaskDialog(createOpenPaperTask(dialog, 'exam'), dialog, workOptions);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		updateStatus('exam', `自动答题失败：${message}`);
		$message.error({ content: message, duration: 8 });
	} finally {
		state.running = false;
		state.runningKind = undefined;
		state.cancelled = false;
		state.currentWorker = undefined;
		updateControls();
		setTimeout(() => {
			state.statusMode.exam = 'section';
			refreshSectionStatus('exam');
		}, 15000);
	}
}

function startExamWatcher() {
	if (state.examWatcher) {
		return;
	}
	state.examWatcher = setInterval(() => {
		autoFillOpenExam().catch(() => undefined);
	}, 1200);
}

function renderPanel(script: Script, panel: any, kind: TaskKind) {
	const refs = state.panels[kind];
	clearInterval(refs.timer);
	const startButton = $ui.button(kind === 'work' ? '开始作业' : '开始考试', { className: 'base-style-button' });
	const stopButton = $ui.button('停止', { className: 'base-style-button-secondary' });
	startButton.onclick = () => runBatch(script, kind);
	stopButton.onclick = () => {
		state.cancelled = true;
		state.currentWorker?.emit('close');
		updateStatus(kind, '正在停止...');
	};

	if (state.statusMode[kind] === 'section') {
		state.status[kind] = describeSection(kind);
	}
	const statusEl = h('div', { className: 'notes card' }, state.status[kind]);
	refs.statusEl = statusEl;
	refs.startButton = startButton;
	refs.stopButton = stopButton;

	const notes = [
		kind === 'work'
			? '「作业」栏目：自动识别右侧“作业”汇总页中的未完成任务。'
			: '「考试」栏目：自动识别右侧“考试”汇总页中的未完成任务。',
		'脚本会逐个打开可答任务，自动填充客观题，上传、讨论类任务会跳过。'
	];
	if (kind === 'work') {
		notes.push('提交前仍需人工检查；开启“自动提交作业”后，题目全部填满会自动提交。');
	} else {
		notes.push('自己打开某场考试后会立即自动答题，不会自动打开考试，也不会自动提交。');
	}

	panel.body.replaceChildren(
		$ui.notes(notes),
		h('div', { style: { display: 'flex', gap: '8px', margin: '8px 0' } }, [startButton, stopButton]),
		statusEl,
		getResultsPanel(kind)
	);

	refs.timer = setInterval(() => refreshSectionStatus(kind), 3000);
	updateControls();
}

type SectionKind = TaskKind | 'discuss';

function routeSection(): SectionKind | undefined {
	const matched = (location.hash || '').match(/\/(work|exam|discuss)(?:$|[/?#])/);
	if (!matched) {
		return undefined;
	}
	const section = matched[1];
	return section === 'discuss' ? 'discuss' : (section as TaskKind);
}

let pinnedSection: SectionKind | undefined;

function pinSection(script: Script, section: SectionKind) {
	if (!location.href.includes('#/reader/')) {
		return;
	}
	if (routeSection() !== section || pinnedSection === section) {
		return;
	}
	pinnedSection = section;
	BackgroundProject.scripts.render.methods.pin(script);
}

function resetResults() {
	CommonProject.scripts.workResults.methods.init();
	state.statusMode.work = 'section';
	state.statusMode.exam = 'section';
}

function pinIfDetected(script: Script, kind: TaskKind) {
	pinSection(script, kind);
}

const readerMatch = [['青蓝云数字教材平台', /qldbook\.com\/index\.html/]] as [string, RegExp][];

const discuss = {
	running: false,
	cancelled: false,
	statusEl: undefined as HTMLElement | undefined,
	startButton: undefined as HTMLInputElement | undefined
};

function getDiscussCards() {
	return $qsa<HTMLElement>('.discuss-card').filter((card) => $qs(card, '.discuss-title .isdone'));
}

function getDiscussTitle(card: HTMLElement) {
	return ($qs(card, '.discuss-title .title')?.textContent || '').trim();
}

const dialogSelector =
	'.discuss-task-box, [class*="task-box"], [role="dialog"], .el-dialog, .el-drawer, .el-message-box, [class*="dialog"], [class*="modal"], [class*="popup"], [class*="drawer"], [class*="overlay"]';

function getDiscussDialogs() {
	return $qsa<HTMLElement>(dialogSelector).filter(
		(item) => isVisible(item) && !item.classList.contains('my-dialog') && !item.closest('.el-popper')
	);
}

function logDialogCandidates() {
	const candidates = $qsa<HTMLElement>(dialogSelector)
		.filter((item) => isVisible(item) && !item.classList.contains('my-dialog'))
		.slice(0, 8);
	$console.log(`候选容器 ${candidates.length} 个`);
	candidates.forEach((item, index) => {
		$console.log(
			`候选${index + 1}: ${item.tagName}.${String(item.className).slice(0, 46)} 文案=${(item.textContent || '')
				.replace(/\s+/g, ' ')
				.slice(0, 36)}`
		);
	});
}

function getDiscussDialog() {
	const list = getDiscussDialogs();
	const withEditor = list.filter((item) => findEditorIn(item));
	return withEditor.at(-1) || list.at(-1);
}

function updateDiscussStatus(text: string) {
	if (discuss.statusEl?.isConnected) {
		discuss.statusEl.textContent = text;
	}
}

function hasDiscussDone(card: HTMLElement) {
	return Boolean($qs(card, '.discuss-title .done'));
}

async function openDiscussTask(card: HTMLElement) {
	card.scrollIntoView({ block: 'center' });
	card.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true, cancelable: true }));
	card.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, cancelable: true }));
	const trigger = $qs<HTMLElement>(card, '.discuss-btns .btns');
	if (!trigger) {
		return undefined;
	}
	const fire = () => {
		trigger.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true, cancelable: true }));
		trigger.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
		trigger.click();
	};
	fire();
	const first = await waitFor(() => getDiscussDialog(), { timeout_seconds: 10, check_period_ms: 400 }).catch(
		() => undefined
	);
	if (first) {
		return first;
	}
	fire();
	return await waitFor(() => getDiscussDialog(), {
		timeout_seconds: 10,
		check_period_ms: 400,
		timeout_message: '等待讨论答题界面超时'
	}).catch(() => undefined);
}

function stripMention(text: string) {
	return text
		.replace(/^\s*@[^\s@：:]{1,24}[：:]\s*/g, '')
		.replace(/^\s*@[^\s@]{1,24}\s+/g, '')
		.replace(/\s+/g, ' ')
		.trim();
}

function readReplyTexts(scope: HTMLElement) {
	const nodes = $qsa<HTMLElement>(scope, '.list-content .content-main, .my-reply-content .text, .content-main');
	if (nodes.length === 0) {
		return $qsa<HTMLElement>(scope, '.list-content')
			.map((item) => {
				const title = $qs(item, '.content-title')?.textContent || '';
				return stripMention((item.textContent || '').replace(title, ''));
			})
			.filter((text) => text.length >= 8);
	}
	const texts = nodes.map((item) => stripMention(item.textContent || '')).filter((text) => text.length >= 8);
	return Array.from(new Set(texts));
}

function hasMyReply(scope: HTMLElement) {
	return Boolean($qs(scope, '.discuss-my, .my-reply-item, .icon-l-myreply'));
}

function getDiscussPopovers() {
	return $qsa<HTMLElement>('.el-popper.el-popover').filter(isVisible);
}

async function openPopoverFor(card: HTMLElement) {
	const before = new Set(getDiscussPopovers().map((item) => item.id));
	const trigger = ($qs<HTMLElement>(card, '.card-left') || card) as HTMLElement;
	card.scrollIntoView({ block: 'center' });
	trigger.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true, cancelable: true }));
	trigger.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, cancelable: true }));
	trigger.click();
	trigger.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
	for (let attempt = 0; attempt < 8; attempt++) {
		await sleep(400);
		const popovers = getDiscussPopovers();
		const describedBy = card.getAttribute('aria-describedby');
		const matched = describedBy ? popovers.find((item) => item.id === describedBy) : undefined;
		if (matched) {
			return matched;
		}
		const fresh = popovers.filter((item) => !before.has(item.id));
		if (fresh.length > 0) {
			return fresh.at(-1);
		}
	}
	return undefined;
}

async function collectDiscussReplies(card: HTMLElement) {
	const popover = await openPopoverFor(card);
	if (!popover) {
		return { texts: [] as string[], mine: false };
	}
	for (let attempt = 0; attempt < 8; attempt++) {
		const texts = readReplyTexts(popover);
		const mine = hasMyReply(popover);
		if (texts.length > 0 || mine) {
			return { texts, mine };
		}
		await sleep(400);
	}
	return { texts: [] as string[], mine: false };
}

function pickFrom(replies: string[], strategy: string) {
	if (replies.length === 0) {
		return '';
	}
	let picked = '';
	if (strategy === 'max-show-up') {
		const counter = new Map<string, number>();
		for (const text of replies) {
			counter.set(text, (counter.get(text) || 0) + 1);
		}
		picked = [...counter.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '';
	} else if (strategy === 'use-newest') {
		picked = replies[0];
	} else {
		picked = replies[Math.floor(Math.random() * replies.length)];
	}
	return picked.length > 600 ? picked.slice(0, 600) : picked;
}

function findEditorIn(root: Document | HTMLElement) {
	const textarea = $qsa<HTMLTextAreaElement>(root as HTMLElement, 'textarea, .el-textarea__inner').find((item) =>
		isVisible(item)
	);
	if (textarea) {
		return { type: 'textarea' as const, element: textarea as HTMLElement };
	}
	const editable = $qsa<HTMLElement>(root as HTMLElement, '.ql-editor, [contenteditable="true"]').find((item) =>
		isVisible(item)
	);
	if (editable) {
		return { type: 'editable' as const, element: editable };
	}
	const input = $qsa<HTMLInputElement>(root as HTMLElement, 'input[type="text"]').find((item) => isVisible(item));
	if (input) {
		return { type: 'textarea' as const, element: input as HTMLElement };
	}
	return undefined;
}

function findDiscussEditor(scope: HTMLElement) {
	const direct = findEditorIn(scope);
	if (direct) {
		return direct;
	}
	for (const frame of $qsa<HTMLIFrameElement>(scope, 'iframe')) {
		const doc = frame.contentDocument;
		if (!doc) {
			continue;
		}
		const nested = findEditorIn(doc);
		if (nested) {
			return nested;
		}
	}
	return undefined;
}

function closeDiscussDialog(dialog: HTMLElement) {
	const close =
		$qs<HTMLElement>(dialog, '.el-dialog__headerbtn, .el-dialog__close, .el-icon-close, .el-drawer__close-btn') ||
		$qsa<HTMLElement>(dialog, 'button, .btns, .el-button')
			.filter((item) => isVisible(item))
			.find((item) => /^(取消|关闭)$/.test((item.textContent || '').trim()));
	close?.click();
}

function fillDiscussComposer(composer: { type: 'textarea' | 'editable'; element: HTMLElement }, text: string) {
	const value = stripMention(text);
	composer.element.focus();
	if (composer.type === 'textarea') {
		const area = composer.element as HTMLTextAreaElement;
		area.value = '';
		area.dispatchEvent(new Event('input', { bubbles: true }));
		area.value = value;
		area.dispatchEvent(new Event('input', { bubbles: true }));
		area.dispatchEvent(new Event('change', { bubbles: true }));
		return;
	}
	composer.element.innerHTML = '';
	composer.element.textContent = value;
	composer.element.dispatchEvent(new Event('input', { bubbles: true }));
}

function findDiscussSubmit(dialog: HTMLElement) {
	const pattern = /^(提交|发表|发布|发送|确定)$/;
	const buttons = $qsa<HTMLElement>(dialog, 'button, .btns, .el-button, [class*="btn"]').filter((item) =>
		isVisible(item)
	);
	const matched = buttons.find((item) => pattern.test((item.textContent || '').trim()));
	if (matched) {
		return matched;
	}
	const texts = $qsa<HTMLElement>(dialog, 'span, div, a, i')
		.filter((item) => isVisible(item) && pattern.test((item.textContent || '').trim()))
		.sort((a, b) => (a.textContent || '').length - (b.textContent || '').length);
	return texts[0];
}

function getDiscussTaskBox() {
	return $qsa<HTMLElement>('.discuss-task-box, [class*="task-box"]')
		.filter((item) => isVisible(item))
		.at(-1);
}

function hasDiscussSuccess() {
	const toast = $qsa<HTMLElement>('.el-message, .el-notification').filter((item) => isVisible(item));
	if (toast.some((item) => /成功/.test(item.textContent || ''))) {
		return true;
	}
	const box = getDiscussTaskBox();
	return Boolean(box && /提交成功|发表成功|回复成功|已提交/.test(box.textContent || ''));
}

async function closeDiscussTaskBox() {
	const box = getDiscussTaskBox();
	if (!box) {
		return;
	}
	const closeIcon = $qs<HTMLElement>(box, '.el-icon-close, .close, [class*="close"]');
	if (closeIcon) {
		closeIcon.click();
		await sleep(800);
		return;
	}
	const pattern = /^(取消|关闭|知道了)$/;
	const buttons = $qsa<HTMLElement>(box, 'button, .btns, .el-button, [class*="btn"], span, div')
		.filter((item) => isVisible(item) && pattern.test((item.textContent || '').trim()))
		.sort((a, b) => (a.textContent || '').length - (b.textContent || '').length);
	buttons[0]?.click();
	await sleep(800);
}

async function postDiscuss(card: HTMLElement, strategy: string, autoSubmit: boolean) {
	if (getDiscussTaskBox()) {
		await closeDiscussTaskBox();
	}
	const collected = await collectDiscussReplies(card);
	$console.log(`话题回复 ${collected.texts.length} 条，已有我的回复=${collected.mine}: ${getDiscussTitle(card)}`);
	if (collected.mine) {
		updateDiscussStatus(`我已经回复过该话题，已跳过：${getDiscussTitle(card)}`);
		$console.log('讨论已回复，跳过: ' + getDiscussTitle(card));
		return false;
	}
	if (collected.texts.length === 0 || strategy === 'not-reply') {
		updateDiscussStatus(`该话题下没有可复制的回复：${getDiscussTitle(card)}`);
		$console.warn('讨论无可用回复: ' + getDiscussTitle(card));
		return false;
	}
	const text = pickFrom(collected.texts, strategy);
	if (!text) {
		updateDiscussStatus(`没有挑出可用内容：${getDiscussTitle(card)}`);
		return false;
	}
	const dialog = await openDiscussTask(card);
	if (!dialog) {
		updateDiscussStatus(`未打开讨论答题界面：${getDiscussTitle(card)}`);
		$console.error('未打开讨论答题界面: ' + getDiscussTitle(card));
		logDialogCandidates();
		return false;
	}
	$console.log(`答题界面: ${String(dialog.className).slice(0, 40)}`);
	const composer = findDiscussEditor(dialog);
	if (!composer) {
		updateDiscussStatus(`答题界面里没找到输入框：${getDiscussTitle(card)}`);
		$console.error('答题界面无输入框: ' + getDiscussTitle(card));
		logDialogCandidates();
		closeDiscussDialog(dialog);
		await sleep(600);
		return false;
	}
	fillDiscussComposer(composer, text);
	const filled =
		composer.type === 'textarea'
			? String((composer.element as HTMLTextAreaElement).value || '').length
			: String(composer.element.textContent || '').length;
	$console.log(`已填入讨论内容（${filled} 字）: ${getDiscussTitle(card)}`);
	if (filled === 0) {
		updateDiscussStatus(`写入后输入框仍是空的：${getDiscussTitle(card)}`);
		closeDiscussDialog(dialog);
		await sleep(600);
		return false;
	}
	await sleep(500);
	if (!autoSubmit) {
		updateDiscussStatus(`已填入内容，等待你手动提交：${getDiscussTitle(card)}`);
		$console.log('已填入，等待手动提交: ' + getDiscussTitle(card));
		await waitFor(() => hasDiscussSuccess() || !getDiscussTaskBox(), {
			timeout_seconds: 300,
			check_period_ms: 800
		}).catch(() => undefined);
		await closeDiscussTaskBox();
		return hasDiscussDone(card) || hasDiscussSuccess();
	}
	const button = findDiscussSubmit(dialog);
	if (!button) {
		updateDiscussStatus(`已填入内容，未找到提交按钮：${getDiscussTitle(card)}`);
		$console.warn('未找到提交按钮: ' + getDiscussTitle(card));
		return false;
	}
	button.click();
	$console.log('已点击提交: ' + getDiscussTitle(card));
	const posted = await waitFor(() => hasDiscussSuccess() || !getDiscussTaskBox() || hasDiscussDone(card), {
		timeout_seconds: 20,
		check_period_ms: 500
	}).catch(() => undefined);
	$console.log(`提交结果：${posted ? '成功' : '未检测到成功提示'}`);
	await closeDiscussTaskBox();
	return Boolean(posted);
}

async function runDiscuss(script: Script) {
	if (state.running || discuss.running) {
		return;
	}
	const strategy = String(QLDProject.scripts.discuss.cfg.discussionStrategy || 'random');
	if (strategy === 'not-reply') {
		$message.warn('讨论自动回复已关闭，请在面板里选择回复方式。');
		return;
	}
	discuss.running = true;
	discuss.cancelled = false;
	if (discuss.startButton) {
		discuss.startButton.disabled = true;
	}
	try {
		BackgroundProject.scripts.render.methods.pin(script);
		const cards = getDiscussCards();
		$console.log(`讨论：识别到 ${cards.length} 个待完成话题`);
		if (cards.length === 0) {
			updateDiscussStatus('没有检测到待完成的讨论。');
			return;
		}
		const autoPublish = Boolean(QLDProject.scripts.discuss.cfg.autoPublish);
		$console.log(`讨论设置：策略=${strategy}，自动提交=${autoPublish ? '开' : '关'}`);
		let done = 0;
		let failed = 0;
		const handled = new Set<string>();
		while (!discuss.cancelled) {
			const pending = getDiscussCards().filter((card) => !handled.has(getDiscussTitle(card)));
			if (pending.length === 0) {
				break;
			}
			const card = pending[0];
			const title = getDiscussTitle(card);
			handled.add(title);
			updateDiscussStatus(`剩余 ${pending.length} 条，正在处理：${title}`);
			try {
				const ok = await postDiscuss(card, strategy, autoPublish);
				if (ok) {
					done++;
				} else {
					failed++;
				}
			} catch (error) {
				failed++;
				const message = error instanceof Error ? error.message : String(error);
				$console.error(`讨论处理异常：${title} - ${message}`);
			}
		}
		updateDiscussStatus(
			discuss.cancelled ? `已停止，成功 ${done} 个讨论。` : `处理结束：成功 ${done} 个，未完成 ${failed} 个。`
		);
		$console.log(`讨论处理结束：成功 ${done}，未完成 ${failed}`);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		updateDiscussStatus(`处理失败：${message}`);
		$message.error({ content: message, duration: 0 });
	} finally {
		discuss.running = false;
		discuss.cancelled = false;
		if (discuss.startButton) {
			discuss.startButton.disabled = false;
		}
	}
}

function pinDiscuss(script: Script) {
	pinSection(script, 'discuss');
}

function renderDiscussPanel(script: Script, panel: any) {
	discuss.statusEl?.remove();
	const startButton = $ui.button('开始讨论', { className: 'base-style-button' });
	const stopButton = $ui.button('停止', { className: 'base-style-button-secondary' });
	startButton.onclick = () => runDiscuss(script);
	stopButton.onclick = () => {
		discuss.cancelled = true;
		updateDiscussStatus('正在停止...');
	};
	discuss.startButton = startButton;
	discuss.statusEl = h('div', { className: 'notes card' }, '点击「开始讨论」处理右侧“讨论”里所有待完成的话题。');
	panel.body.replaceChildren(
		$ui.notes([
			'「讨论」栏目：扫描右侧“讨论”列表里标记为“待完成”的话题。',
			'逐条点开卡片右上角的“去完成”，在弹出的答题界面里复制一条已有回复。',
			'该话题下没有任何回复时会跳过，需要自己写。',
			'开启“自动发表”后会自动点发表；关闭时只填入内容，由你手动发表。',
			'注意：内容来自题库，发表前建议自行确认。'
		]),
		h('div', { style: { display: 'flex', gap: '8px', margin: '8px 0' } }, [startButton, stopButton]),
		discuss.statusEl
	);
}

export const QLDProject = Project.create({
	name: '青蓝云数字教材',
	domains: ['qldbook.com'],
	scripts: {
		work: new Script({
			name: '📝 作业',
			matches: readerMatch,
			namespace: 'qld.work.main',
			configs: {
				autoSubmit: {
					sync: true,
					defaultValue: false,
					label: '自动提交作业',
					attrs: {
						type: 'checkbox',
						title: '题目全部填满后自动点击“提交”，未填满时仍等待手动提交'
					}
				}
			},
			oncomplete() {
				resetResults();
				pinIfDetected(this, 'work');
			},
			onhistorychange() {
				pinIfDetected(this, 'work');
			},
			onrender({ panel }) {
				renderPanel(this, panel, 'work');
			}
		}),
		discuss: new Script({
			name: '💬 讨论',
			matches: readerMatch,
			namespace: 'qld.discuss.main',
			configs: {
				discussionStrategy: {
					sync: true,
					defaultValue: 'random' as 'not-reply' | 'random' | 'max-show-up' | 'use-newest',
					label: '讨论自动回复方式',
					tag: 'select',
					attrs: {
						title: '从该话题下已有的回复里挑一条复制，随机 / 出现最多 / 最新；选择“不回复”则完全不处理讨论。'
					},
					options: [
						['not-reply', '不回复讨论'],
						['random', '随机抽取一条回复'],
						['max-show-up', '复制出现次数最多的回复'],
						['use-newest', '复制最新的一条回复']
					]
				},
				autoPublish: {
					sync: true,
					defaultValue: false,
					label: '自动提交',
					attrs: {
						type: 'checkbox',
						title: '填入内容后自动点击提交；关闭时只填内容，由你确认后手动提交'
					}
				}
			},
			oncomplete() {
				pinDiscuss(this);
			},
			onhistorychange() {
				pinDiscuss(this);
			},
			onrender({ panel }) {
				renderDiscussPanel(this, panel);
			}
		}),
		exam: new Script({
			name: '📝 考试',
			matches: readerMatch,
			namespace: 'qld.exam.main',
			configs: {
				autoFill: {
					sync: true,
					defaultValue: true,
					label: '打开考试自动答题',
					attrs: {
						type: 'checkbox',
						title: '当你自己打开某场考试的试卷后自动开始答题，不会自动打开考试，也不会自动提交'
					}
				}
			},
			oncomplete() {
				pinIfDetected(this, 'exam');
				startExamWatcher();
			},
			onhistorychange() {
				pinIfDetected(this, 'exam');
				startExamWatcher();
			},
			onrender({ panel }) {
				renderPanel(this, panel, 'exam');
			}
		})
	}
});
