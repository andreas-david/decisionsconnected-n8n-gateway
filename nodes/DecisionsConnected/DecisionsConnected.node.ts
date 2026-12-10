import type {
	IDataObject,
	IExecuteFunctions,
	ILoadOptionsFunctions,
	INodeExecutionData,
	INodeListSearchResult,
	INodeProperties,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';
import type { Card } from '../shared/api';
import { apiOrThrow, searchDecisions, shortHash } from '../shared/api';
import { similarity } from './similarity';

const LINK_TYPES = [
	{ name: 'Based On', value: 'based_on' },
	{ name: 'Check', value: 'check' },
	{ name: 'No Effect', value: 'no_effect' },
	{ name: 'Blocks', value: 'blocks' },
	{ name: 'Ends', value: 'ends' },
];

/** A "Decision" field that lets the user pick from the list of decisions or type the key. */
type Show = NonNullable<INodeProperties['displayOptions']>['show'];

function decisionField(show: Show): INodeProperties {
	return {
		displayName: 'Decision',
		name: 'decision',
		type: 'resourceLocator',
		default: { mode: 'list', value: '' },
		required: true,
		displayOptions: { show },
		modes: [
			{
				displayName: 'From List',
				name: 'list',
				type: 'list',
				typeOptions: { searchListMethod: 'searchDecisions', searchable: true },
			},
			{
				displayName: 'By Key',
				name: 'key',
				type: 'string',
				placeholder: 'e.g. j72qgp5ghfmudcdh',
			},
		],
	};
}

const optionList = (show: Show, withDescription: boolean): INodeProperties => ({
	displayName: 'Options',
	name: 'options',
	type: 'fixedCollection',
	typeOptions: { multipleValues: true },
	default: { values: [] },
	placeholder: 'Add Option',
	displayOptions: { show },
	options: [
		{
			displayName: 'Option',
			name: 'values',
			values: [
				{ displayName: 'Title', name: 'title', type: 'string', default: '' },
				...(withDescription
					? [
							{
								displayName: 'Description',
								name: 'description',
								type: 'string' as const,
								default: '',
							},
						]
					: []),
			],
		},
	],
});

const dateOnly = (v: unknown): string => String(v ?? '').slice(0, 10);

function idemKey(ctx: IExecuteFunctions, i: number, content: string): string {
	const wf = String(ctx.getWorkflow().id ?? 'wf').slice(0, 20);
	return `n8n-${wf}-${ctx.getNode().id.slice(0, 20)}-${ctx.getExecutionId()}-${i}-${shortHash(content)}`;
}

function cardSummary(c: Card): IDataObject {
	return {
		key: c.key,
		title: c.title,
		status: c.status,
		isDecided: c.status === 'decided',
		acceptedOption: c.acceptedOption ?? null,
		needsReview: Boolean(c.needsReview),
		changeRequested: Boolean(c.changeRequested),
		affectedByChange: Boolean(c.affectedByChange),
		url: c.url ?? null,
	};
}

export class DecisionsConnected implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'DecisionsConnected',
		name: 'decisionsConnected',
		icon: {
			light: 'file:decisionsconnected.svg',
			dark: 'file:decisionsconnected.dark.svg',
		},
		group: ['transform'],
		version: [1],
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description: 'Read decisions, check what was decided, ask a question or draft a decision',
		defaults: { name: 'DecisionsConnected' },
		usableAsTool: true,
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: 'decisionsConnectedApi', required: true }],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{ name: 'Comment', value: 'comment' },
					{ name: 'Decision', value: 'decision' },
					{ name: 'Draft', value: 'draft' },
					{ name: 'Graph', value: 'graph' },
					{ name: 'Link', value: 'link' },
					{ name: 'Project', value: 'project' },
				],
				default: 'decision',
			},

			// ---------------------------------------------------------------- Decision
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['decision'] } },
				options: [
					{
						name: 'Ask',
						value: 'ask',
						action: 'Ask a question the team should decide',
						description: 'Find the question if it exists, otherwise create a draft for the team',
					},
					{
						name: 'Check',
						value: 'check',
						action: 'Check what was decided',
						description: 'Is the decision made, and which option was chosen',
					},
					{ name: 'Get', value: 'get', action: 'Get a decision' },
					{
						name: 'Get Impact',
						value: 'getImpact',
						action: 'Get the effects of a change',
						description: 'Which decisions end, are blocked or need a check if an option changes',
					},
					{ name: 'Get Many', value: 'getMany', action: 'Get many decisions' },
				],
				default: 'check',
			},
			decisionField({ resource: ['decision'], operation: ['get', 'check', 'getImpact'] }),
			{
				displayName: 'Expected Option',
				name: 'expectedOption',
				type: 'string',
				default: '',
				description:
					'Title or key of the option you expect. The result then has matchesExpected (true or false). Branch with an IF node.',
				displayOptions: { show: { resource: ['decision'], operation: ['check'] } },
			},
			{
				displayName: 'Limit',
				name: 'limit',
				type: 'number',
				typeOptions: { minValue: 1, maxValue: 500 },
				default: 50,
				description: 'Max number of results to return',
				displayOptions: { show: { resource: ['decision'], operation: ['getMany'] } },
			},
			{
				displayName: 'Filters',
				name: 'filters',
				type: 'collection',
				placeholder: 'Add Filter',
				default: {},
				displayOptions: { show: { resource: ['decision'], operation: ['getMany'] } },
				options: [
					{
						displayName: 'Status',
						name: 'status',
						type: 'multiOptions',
						options: [
							{ name: 'Decided', value: 'decided' },
							{ name: 'Draft', value: 'draft' },
							{ name: 'Open', value: 'open' },
							{ name: 'Voting', value: 'voting' },
						],
						default: [],
					},
					{
						displayName: 'Thread',
						name: 'thread',
						type: 'string',
						default: '',
						description: 'Name of the thread (the name of its first decision)',
					},
				],
			},
			// Ask
			{
				displayName: 'Question',
				name: 'askTitle',
				type: 'string',
				default: '',
				required: true,
				placeholder: 'e.g. Which payment provider do we use?',
				displayOptions: { show: { resource: ['decision'], operation: ['ask'] } },
			},
			{
				...optionList({ resource: ['decision'], operation: ['ask'] }, false),
				name: 'askOptions',
				description: 'At least two options. "Stay as is" or "Do nothing" count.',
			},
			{
				displayName: 'Context',
				name: 'askContext',
				type: 'string',
				typeOptions: { rows: 3 },
				default: '',
				description: 'What is it about, why now',
				displayOptions: { show: { resource: ['decision'], operation: ['ask'] } },
			},
			{
				displayName: 'Additional Fields',
				name: 'askMore',
				type: 'collection',
				placeholder: 'Add Field',
				default: {},
				displayOptions: { show: { resource: ['decision'], operation: ['ask'] } },
				options: [
					{
						displayName: 'Assumption',
						name: 'assumption',
						type: 'string',
						default: '',
						description: 'What the workflow assumes until the team has decided',
					},
					{
						displayName: 'Blocks Work',
						name: 'blocksWork',
						type: 'boolean',
						default: false,
						description: 'Whether the question blocks the work until decided',
					},
					{
						displayName: 'Create Even If Similar Exists',
						name: 'force',
						type: 'boolean',
						default: false,
						description: 'Whether to create the draft even when a similar question already exists',
					},
					{ displayName: 'Due Date', name: 'dueDate', type: 'dateTime', default: '' },
					{ displayName: 'Source', name: 'source', type: 'string', default: '' },
					{ displayName: 'Thread', name: 'thread', type: 'string', default: '' },
				],
			},

			// ---------------------------------------------------------------- Draft
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['draft'] } },
				options: [
					{
						name: 'Add Option',
						value: 'addOption',
						action: 'Add an option to a draft',
						description: 'Add an option to a draft this key created and nobody has published yet',
					},
					{
						name: 'Create',
						value: 'create',
						action: 'Create a draft decision',
						description: 'Create a draft with options. A person reviews and publishes it.',
					},
				],
				default: 'create',
			},
			{
				displayName: 'Title',
				name: 'title',
				type: 'string',
				default: '',
				required: true,
				displayOptions: { show: { resource: ['draft'], operation: ['create'] } },
			},
			{
				displayName: 'Description',
				name: 'description',
				type: 'string',
				typeOptions: { rows: 3 },
				default: '',
				displayOptions: { show: { resource: ['draft'], operation: ['create'] } },
			},
			optionList({ resource: ['draft'], operation: ['create'] }, true),
			{
				displayName: 'Additional Fields',
				name: 'draftMore',
				type: 'collection',
				placeholder: 'Add Field',
				default: {},
				displayOptions: { show: { resource: ['draft'], operation: ['create'] } },
				options: [
					{ displayName: 'Due Date', name: 'dueDate', type: 'dateTime', default: '' },
					{
						displayName: 'Parents',
						name: 'parents',
						type: 'fixedCollection',
						typeOptions: { multipleValues: true },
						default: { values: [] },
						placeholder: 'Add Parent',
						description: 'Decisions this draft builds on',
						options: [
							{
								displayName: 'Parent',
								name: 'values',
								values: [
									{
										displayName: 'Decision Key',
										name: 'decision',
										type: 'string',
										default: '',
									},
									{
										displayName: 'Option Key',
										name: 'option',
										type: 'string',
										default: '',
										description: 'Key of the parent option this draft depends on',
									},
									{
										displayName: 'Link Type',
										name: 'type',
										type: 'options',
										options: LINK_TYPES,
										default: 'based_on',
									},
								],
							},
						],
					},
					{ displayName: 'Thread', name: 'thread', type: 'string', default: '' },
				],
			},
			{
				displayName: 'Draft Key',
				name: 'draftKey',
				type: 'string',
				default: '',
				required: true,
				displayOptions: { show: { resource: ['draft'], operation: ['addOption'] } },
			},
			{
				displayName: 'Option Title',
				name: 'optionTitle',
				type: 'string',
				default: '',
				required: true,
				displayOptions: { show: { resource: ['draft'], operation: ['addOption'] } },
			},
			{
				displayName: 'Option Description',
				name: 'optionDescription',
				type: 'string',
				default: '',
				displayOptions: { show: { resource: ['draft'], operation: ['addOption'] } },
			},

			// ---------------------------------------------------------------- Comment
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['comment'] } },
				options: [
					{
						name: 'Create',
						value: 'create',
						action: 'Comment on a decision',
						description: 'Comment on a published decision or one of its options',
					},
				],
				default: 'create',
			},
			decisionField({ resource: ['comment'], operation: ['create'] }),
			{
				displayName: 'Option Key',
				name: 'commentOption',
				type: 'string',
				default: '',
				description: 'Leave empty to comment on the decision itself',
				displayOptions: { show: { resource: ['comment'], operation: ['create'] } },
			},
			{
				displayName: 'Text',
				name: 'text',
				type: 'string',
				typeOptions: { rows: 3 },
				default: '',
				required: true,
				displayOptions: { show: { resource: ['comment'], operation: ['create'] } },
			},

			// ---------------------------------------------------------------- Link
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['link'] } },
				options: [
					{
						name: 'Propose',
						value: 'propose',
						action: 'Propose a link between decisions',
						description: 'The link stays requested until a person accepts it',
					},
				],
				default: 'propose',
			},
			{
				displayName: 'Child Decision Key',
				name: 'child',
				type: 'string',
				default: '',
				required: true,
				description: 'The decision that depends on the parent',
				displayOptions: { show: { resource: ['link'], operation: ['propose'] } },
			},
			{
				displayName: 'Parent Decision Key',
				name: 'parent',
				type: 'string',
				default: '',
				required: true,
				displayOptions: { show: { resource: ['link'], operation: ['propose'] } },
			},
			{
				displayName: 'Parent Option Key',
				name: 'parentOption',
				type: 'string',
				default: '',
				required: true,
				description: 'The option of the parent that the child depends on',
				displayOptions: { show: { resource: ['link'], operation: ['propose'] } },
			},
			{
				displayName: 'Link Type',
				name: 'linkType',
				type: 'options',
				options: LINK_TYPES,
				default: 'based_on',
				description: 'What the chosen option means for the child',
				displayOptions: { show: { resource: ['link'], operation: ['propose'] } },
			},
			{
				displayName: 'Other Options',
				name: 'linkOthers',
				type: 'options',
				options: LINK_TYPES,
				default: 'no_effect',
				description: 'What the other options of the parent mean for the child',
				displayOptions: { show: { resource: ['link'], operation: ['propose'] } },
			},

			// ---------------------------------------------------------------- Graph, Project
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['graph'] } },
				options: [
					{
						name: 'Get',
						value: 'get',
						action: 'Get the graph',
						description: 'Nodes and edges of all decisions of the project',
					},
				],
				default: 'get',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['project'] } },
				options: [{ name: 'Get', value: 'get', action: 'Get the project' }],
				default: 'get',
			},
		],
	};

	methods = {
		listSearch: {
			async searchDecisions(
				this: ILoadOptionsFunctions,
				filter?: string,
			): Promise<INodeListSearchResult> {
				return await searchDecisions(this, filter, (d) => d.key);
			},
		},
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const out: INodeExecutionData[] = [];
		const resource = this.getNodeParameter('resource', 0) as string;
		const operation = this.getNodeParameter('operation', 0) as string;

		for (let i = 0; i < items.length; i++) {
			try {
				const rows = await run(this, resource, operation, i);
				for (const r of rows) out.push({ json: r, pairedItem: i });
			} catch (error) {
				if (this.continueOnFail()) {
					out.push({ json: { error: (error as Error).message }, pairedItem: i });
					continue;
				}
				throw new NodeOperationError(this.getNode(), error as Error, { itemIndex: i });
			}
		}
		return [out];
	}
}

async function run(
	ctx: IExecuteFunctions,
	resource: string,
	operation: string,
	i: number,
): Promise<IDataObject[]> {
	const keyOf = () => ctx.getNodeParameter('decision', i, '', { extractValue: true }) as string;
	const node = ctx.getNode();

	if (resource === 'project') {
		const r = await apiOrThrow(ctx, 'GET', '/v1/projects');
		return (r.projects as IDataObject[]) ?? [];
	}
	if (resource === 'graph') {
		const r = await apiOrThrow(ctx, 'GET', '/v1/graph');
		return [{ nodes: r.nodes ?? [], edges: r.edges ?? [] }];
	}

	if (resource === 'decision') {
		if (operation === 'getMany') {
			const f = ctx.getNodeParameter('filters', i, {}) as { status?: string[]; thread?: string };
			const qs: IDataObject = { limit: ctx.getNodeParameter('limit', i, 50) as number };
			if (f.status?.length) qs.status = f.status.join(',');
			if (f.thread) qs.thread = f.thread;
			const r = await apiOrThrow(ctx, 'GET', '/v1/decisions', qs);
			return (r.decisions as IDataObject[]) ?? [];
		}
		if (operation === 'get' || operation === 'check' || operation === 'getImpact') {
			const key = keyOf();
			if (!key) throw new NodeOperationError(node, 'Choose a decision', { itemIndex: i });
			if (operation === 'getImpact') {
				const r = await apiOrThrow(ctx, 'GET', '/v1/impact', { key }, undefined, key);
				return [{ decision: key, decided: r.decided, options: r.options }];
			}
			const r = await apiOrThrow(ctx, 'GET', '/v1/decision', { key }, undefined, key);
			const d = r.decision as unknown as Card;
			if (operation === 'get') {
				return [
					{
						...(r.decision as IDataObject),
						optionDetails: r.optionDetails ?? [],
						comments: r.comments ?? [],
						change: r.change ?? null,
					},
				];
			}
			const accepted = d.options.find((o) => o.accepted);
			const res: IDataObject = {
				...cardSummary(d),
				acceptedOption: accepted ? { key: accepted.key, title: accepted.title } : null,
			};
			const expected = String(ctx.getNodeParameter('expectedOption', i, '') ?? '').trim();
			if (expected) {
				res.matchesExpected = Boolean(
					accepted &&
						(accepted.key === expected || accepted.title.toLowerCase() === expected.toLowerCase()),
				);
			}
			return [res];
		}
		if (operation === 'ask') return [await ask(ctx, i)];
	}

	if (resource === 'draft') {
		if (operation === 'create') {
			const title = (ctx.getNodeParameter('title', i) as string).trim();
			if (!title) throw new NodeOperationError(node, 'Title is required', { itemIndex: i });
			const opts = (
				(ctx.getNodeParameter('options', i, {}) as { values?: IDataObject[] }).values ?? []
			).filter((o) => String(o.title ?? '').trim());
			const more = ctx.getNodeParameter('draftMore', i, {}) as IDataObject;
			const body: IDataObject = {
				title,
				description: ctx.getNodeParameter('description', i, '') as string,
				options: opts.map((o) => ({ title: o.title, description: o.description ?? '' })),
			};
			if (more.thread) body.thread = more.thread;
			if (more.dueDate) body.dueDate = dateOnly(more.dueDate);
			const parents = ((more.parents as { values?: IDataObject[] })?.values ?? []).filter(
				(p) => p.decision && p.option,
			);
			if (parents.length) body.parents = parents.map((p) => ({ ...p, others: 'no_effect' }));
			body.idempotencyKey = idemKey(ctx, i, JSON.stringify(body));
			const r = await apiOrThrow(ctx, 'POST', '/v1/drafts', undefined, body);
			return [{ ...(r.draft as IDataObject), replayed: Boolean(r.replayed) }];
		}
		if (operation === 'addOption') {
			const r = await apiOrThrow(ctx, 'POST', '/v1/options', undefined, {
				decision: ctx.getNodeParameter('draftKey', i) as string,
				title: ctx.getNodeParameter('optionTitle', i) as string,
				description: ctx.getNodeParameter('optionDescription', i, '') as string,
			});
			return [r.option as IDataObject];
		}
	}

	if (resource === 'comment' && operation === 'create') {
		const key = keyOf();
		if (!key) throw new NodeOperationError(node, 'Choose a decision', { itemIndex: i });
		const text = ctx.getNodeParameter('text', i) as string;
		const option = ctx.getNodeParameter('commentOption', i, '') as string;
		const r = await apiOrThrow(
			ctx,
			'POST',
			'/v1/comments',
			undefined,
			{ decision: key, text, option, idempotencyKey: idemKey(ctx, i, key + option + text) },
			key,
		);
		return [{ decision: key, ...(r.comment as IDataObject) }];
	}

	if (resource === 'link' && operation === 'propose') {
		const r = await apiOrThrow(ctx, 'POST', '/v1/links', undefined, {
			child: ctx.getNodeParameter('child', i) as string,
			parent: ctx.getNodeParameter('parent', i) as string,
			option: ctx.getNodeParameter('parentOption', i) as string,
			type: ctx.getNodeParameter('linkType', i) as string,
			others: ctx.getNodeParameter('linkOthers', i) as string,
		});
		return [r.link as IDataObject];
	}

	throw new NodeOperationError(node, `Unknown operation: ${resource} / ${operation}`, {
		itemIndex: i,
	});
}

/** Ask: finds a similar question first, otherwise creates a draft for the team (like the "ask" command of the skill). */
async function ask(ctx: IExecuteFunctions, i: number): Promise<IDataObject> {
	const node = ctx.getNode();
	let title = (ctx.getNodeParameter('askTitle', i) as string).trim();
	const options = (
		(ctx.getNodeParameter('askOptions', i, {}) as { values?: IDataObject[] }).values ?? []
	)
		.map((o) => String(o.title ?? '').trim())
		.filter(Boolean);
	if (!title) throw new NodeOperationError(node, 'The question is required', { itemIndex: i });
	if (options.length < 2) {
		throw new NodeOperationError(node, 'Give at least two options', {
			itemIndex: i,
			description: 'Also "Stay as is" or "Do nothing" count as options.',
		});
	}
	if (!title.endsWith('?')) title += '?';
	const more = ctx.getNodeParameter('askMore', i, {}) as IDataObject;

	if (!more.force) {
		const all = (await apiOrThrow(ctx, 'GET', '/v1/decisions', { limit: 500 })) as unknown as {
			decisions: Card[];
		};
		const hits = (all.decisions ?? [])
			.map((c) => ({ c, s: similarity(title, options, c) }))
			.filter((x) => x.s >= 0.72)
			.sort((a, b) => b.s - a.s)
			.slice(0, 3);
		if (hits.length) {
			return {
				result: 'exists',
				matches: hits.map(({ c, s }) => ({
					key: c.key,
					title: c.title,
					status: c.status,
					acceptedOption: c.acceptedOption ?? null,
					options: c.options.map((o) => o.title),
					similarity: Math.round(s * 100) / 100,
					url: c.url ?? null,
				})),
			};
		}
	}

	const parts: string[] = [];
	const context = String(ctx.getNodeParameter('askContext', i, '') ?? '').trim();
	if (context) parts.push(context);
	if (more.source) parts.push('Source: ' + String(more.source).trim());
	parts.push('Blocks work: ' + (more.blocksWork ? 'yes' : 'no') + '.');
	if (more.assumption) parts.push('Assumption until decided: ' + String(more.assumption).trim());
	parts.push('Asked by an n8n workflow. Please review, publish and decide.');
	const body: IDataObject = {
		title,
		description: parts.join('\n\n'),
		options: options.map((t) => ({ title: t })),
	};
	if (more.thread) body.thread = more.thread;
	if (more.dueDate) body.dueDate = dateOnly(more.dueDate);
	// Same question, same key: running the workflow again does not create a second draft
	body.idempotencyKey = `n8n-ask-${shortHash(JSON.stringify([title, options]))}`;
	const r = await apiOrThrow(ctx, 'POST', '/v1/drafts', undefined, body);
	return {
		result: 'drafted',
		draft: r.draft as IDataObject,
		assumption: (more.assumption as string) || null,
		blocksWork: Boolean(more.blocksWork),
	};
}
