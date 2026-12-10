import type {
	IDataObject,
	IExecuteFunctions,
	ILoadOptionsFunctions,
	INodeExecutionData,
	INodeListSearchResult,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';
import type { Card } from '../shared/api';
import { api, friendly, searchDecisions, shortHash } from '../shared/api';

/** What the list search stores in the Decision field: the key plus the options at that moment (they become the outputs). */
type Snapshot = { k: string; o: Array<[string, string]> };

function parseSnapshot(raw: unknown): Snapshot | null {
	if (typeof raw !== 'string' || !raw.startsWith('{')) return null;
	try {
		const v = JSON.parse(raw) as Snapshot;
		return v && typeof v.k === 'string' && Array.isArray(v.o) ? v : null;
	} catch {
		return null;
	}
}

// The outputs are computed from the node parameters in the editor: the first output is the decision itself,
// then one output per option. In "existing" mode the options come from the snapshot stored in the Decision field,
// in "create" mode from the option list of the node.
const OUTPUTS = `={{ (() => {
	const out = [{ type: 'main', displayName: 'Decision' }];
	let titles = [];
	if ($parameter.operation === 'create') {
		titles = (($parameter.newOptions || {}).values || []).map((o) => o.title || '(empty)');
	} else {
		const d = $parameter.decision;
		const raw = d && typeof d === 'object' ? d.value : d;
		if (typeof raw === 'string' && raw.startsWith('{')) {
			try { titles = JSON.parse(raw).o.map((x) => x[1]); } catch (e) { titles = []; }
		}
	}
	titles.forEach((t) => out.push({ type: 'main', displayName: String(t).slice(0, 40) }));
	return out;
})() }}`;

export class DecisionGateway implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'DecisionsConnected Decision Gateway',
		name: 'decisionGateway',
		icon: { light: 'file:decisionsconnected.svg', dark: 'file:decisionsconnected.dark.svg' },
		group: ['transform'],
		version: [1],
		subtitle: '={{$parameter["operation"] === "create" ? "Create decision draft" : "Route by decision"}}',
		description: 'Branch a workflow by the chosen option of a decision, or draft a new decision',
		defaults: { name: 'Decision Gateway' },
		inputs: [NodeConnectionTypes.Main],
		usableAsTool: true,
		outputs: OUTPUTS,
		credentials: [{ name: 'decisionsConnectedApi', required: true }],
		properties: [
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				options: [
					{
						name: 'Route by Decision',
						value: 'route',
						action: 'Route by the chosen option of a decision',
						description: 'Send the items out of the output of the option that was chosen',
					},
					{
						name: 'Create Decision Draft',
						value: 'create',
						action: 'Create a decision draft and route by it',
						description: 'Create a draft with the given options, then route by it',
					},
				],
				default: 'route',
			},
			{
				displayName: 'Decision',
				name: 'decision',
				type: 'resourceLocator',
				default: { mode: 'list', value: '' },
				required: true,
				displayOptions: { show: { operation: ['route'] } },
				description:
					'Choose from the list to get one output per option. By key, the node has only the Decision output.',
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
			},
			{
				displayName: 'Title',
				name: 'newTitle',
				type: 'string',
				default: '',
				required: true,
				displayOptions: { show: { operation: ['create'] } },
			},
			{
				displayName: 'Description',
				name: 'newDescription',
				type: 'string',
				typeOptions: { rows: 3 },
				default: '',
				displayOptions: { show: { operation: ['create'] } },
			},
			{
				displayName: 'Options',
				name: 'newOptions',
				type: 'fixedCollection',
				typeOptions: { multipleValues: true },
				default: { values: [] },
				placeholder: 'Add Option',
				description: 'Each option becomes an output of this node',
				displayOptions: { show: { operation: ['create'] } },
				options: [
					{
						displayName: 'Option',
						name: 'values',
						values: [{ displayName: 'Title', name: 'title', type: 'string', default: '' }],
					},
				],
			},
			{
				displayName:
					'The first run creates one draft and remembers it. Later runs use that draft. A person publishes it in DecisionsConnected. Test runs also create the draft.',
				name: 'createNotice',
				type: 'notice',
				default: '',
				displayOptions: { show: { operation: ['create'] } },
			},
			{
				displayName: 'Option Outputs',
				name: 'optionOutputs',
				type: 'options',
				default: 'route',
				options: [
					{
						name: 'Route (Only the Chosen Option Sends)',
						value: 'route',
						description: 'Only the output of the chosen option sends an item, the others stay empty',
					},
					{
						name: 'Report (True or False on Every Output)',
						value: 'report',
						description: 'Every option output sends an item: true for the chosen option, false for the others',
					},
				],
			},
		],
	};

	methods = {
		listSearch: {
			async searchDecisions(this: ILoadOptionsFunctions, filter?: string): Promise<INodeListSearchResult> {
				return await searchDecisions(this, filter, (d) =>
					JSON.stringify({ k: d.key, o: d.options.map((o) => [o.key, o.title]) }),
				);
			},
		},
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const source = this.getNodeParameter('operation', 0) as string;
		const mode = this.getNodeParameter('optionOutputs', 0) as string;
		const node = this.getNode();

		let key = '';
		let snapshot: Array<[string, string]> | null = null;

		if (source === 'create') {
			const title = (this.getNodeParameter('newTitle', 0) as string).trim();
			const opts = ((this.getNodeParameter('newOptions', 0) as { values?: Array<{ title: string }> }).values ?? [])
				.map((o) => o.title.trim())
				.filter(Boolean);
			if (!title) throw new NodeOperationError(node, 'Title is required');
			const store = this.getWorkflowStaticData('node') as { created?: Record<string, string> };
			store.created ??= {};
			const sig = title + '\n' + opts.join('\n');
			if (!store.created[sig]) {
				const idem = `n8n-${this.getWorkflow().id ?? 'wf'}-${node.id}-${shortHash(sig)}`;
				let r: IDataObject;
				try {
					r = await api(this, 'POST', '/v1/drafts', undefined, {
						title,
						description: this.getNodeParameter('newDescription', 0) as string,
						options: opts.map((t) => ({ title: t })),
						idempotencyKey: idem,
					});
				} catch (e) {
					throw new NodeOperationError(node, friendly(e), { description: 'Creating the draft failed.' });
				}
				const k = String((r.draft as IDataObject | undefined)?.key ?? '');
				if (!k) throw new NodeOperationError(node, 'The draft was created but no key came back');
				store.created[sig] = k;
			}
			key = store.created[sig];
			snapshot = opts.map((t) => ['', t]);
		} else {
			const raw = this.getNodeParameter('decision', 0, '', { extractValue: true }) as string;
			const snap = parseSnapshot(raw);
			key = snap ? snap.k : String(raw);
			snapshot = snap ? snap.o : null;
			if (!key) throw new NodeOperationError(node, 'Choose a decision');
		}

		let card: Card;
		try {
			const r = (await api(this, 'GET', '/v1/decision', { key })) as unknown as { decision: Card };
			card = r.decision;
		} catch (e) {
			throw new NodeOperationError(node, friendly(e, key), {
				description: 'The decision may have been deleted, or the key has no access to it.',
			});
		}

		const accepted = card.options.find((o) => o.accepted);
		const general: INodeExecutionData[] = [];
		const optionOut: INodeExecutionData[][] = (snapshot ?? []).map(() => []);

		let chosenIndex = -1;
		if (snapshot && accepted) {
			chosenIndex = snapshot.findIndex(([k, t]) => (k ? k === accepted.key : t === accepted.title));
			if (chosenIndex < 0) {
				throw new NodeOperationError(
					node,
					'Outputs are out of date: the chosen option is not an output of this node',
					{ description: 'Open the node, choose the decision again, and reconnect the new output.' },
				);
			}
		}

		const decisionJson: IDataObject = {
			decision: {
				key: card.key,
				title: card.title,
				status: card.status,
				acceptedOption: card.acceptedOption ?? null,
				needsReview: Boolean(card.needsReview),
				changeRequested: Boolean(card.changeRequested),
				url: card.url ?? null,
				options: card.options.map((o) => ({ key: o.key, title: o.title, accepted: o.accepted, votes: o.votes ?? 0 })),
			},
		};

		items.forEach((item, i) => {
			general.push({ json: { ...item.json, ...decisionJson }, pairedItem: i });
			if (!snapshot) return;
			snapshot.forEach(([, title], oi) => {
				const isChosen = oi === chosenIndex;
				const row = { json: { ...item.json, option: title, result: isChosen }, pairedItem: i } as INodeExecutionData;
				if (mode === 'report' || isChosen) optionOut[oi].push(row);
			});
		});

		return [general, ...optionOut];
	}
}
