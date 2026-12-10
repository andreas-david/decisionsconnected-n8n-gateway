import type {
	IDataObject,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
	IPollFunctions,
} from 'n8n-workflow';
import { NodeConnectionTypes } from 'n8n-workflow';
import { apiOrThrow } from '../shared/api';

type EventRow = IDataObject & { id: number; type: string; at: string; decision: IDataObject };

/** The events the API knows (GET /v1/events), with what each one means. */
const EVENTS = [
	{ name: 'Change Applied', value: 'change_applied', description: 'A change request was approved and carried out (old and new option)' },
	{ name: 'Change Requested', value: 'change_requested', description: 'A change request was made, the hearing is running' },
	{ name: 'Commented', value: 'commented', description: 'A new comment on a decision' },
	{ name: 'Decided', value: 'decided', description: 'A decision was made (with the chosen option)' },
	{ name: 'Due Soon', value: 'due_soon', description: 'The due date of an open decision is in three days or less' },
	{ name: 'Link Accepted', value: 'link_accepted', description: 'A link between decisions was accepted' },
	{ name: 'Link Rejected', value: 'link_rejected', description: 'A link between decisions was rejected' },
	{ name: 'Link Requested', value: 'link_requested', description: 'A link between decisions was proposed' },
	{ name: 'Overdue', value: 'overdue', description: 'The due date of a decision has passed without a decision' },
	{ name: 'Published', value: 'published', description: 'A new decision was published' },
	{ name: 'Reopened', value: 'reopened', description: 'A decision was reopened (the previous option no longer applies)' },
	{ name: 'Review Needed', value: 'review_needed', description: 'A follow-up decision needs a check because its basis changed' },
];

const IMPACT_EVENTS = ['reopened', 'change_requested', 'change_applied'];

export class DecisionsConnectedTrigger implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'DecisionsConnected Trigger',
		name: 'decisionsConnectedTrigger',
		icon: {
			light: 'file:decisionsconnected.svg',
			dark: 'file:decisionsconnected.dark.svg',
		},
		group: ['trigger'],
		version: [1],
		subtitle: '={{$parameter["events"].join(", ")}}',
		description: 'Starts the workflow when something happens to a decision',
		defaults: { name: 'DecisionsConnected Trigger' },
		polling: true,
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: 'decisionsConnectedApi', required: true }],
		properties: [
			{
				displayName: 'Events',
				name: 'events',
				type: 'multiOptions',
				options: EVENTS,
				default: ['decided', 'reopened', 'change_applied'],
				required: true,
				description: 'Which events start the workflow',
			},
			{
				displayName: 'Filters',
				name: 'filters',
				type: 'collection',
				placeholder: 'Add Filter',
				default: {},
				options: [
					{
						displayName: 'Decision Key',
						name: 'decision',
						type: 'string',
						default: '',
						description: 'Only events of this decision',
					},
					{
						displayName: 'Thread',
						name: 'thread',
						type: 'string',
						default: '',
						description: 'Only events of decisions in this thread',
					},
				],
			},
			{
				displayName:
					'The workflow starts from now on: events from before it was activated are not replayed. A test run in the editor shows the latest five events.',
				name: 'notice',
				type: 'notice',
				default: '',
			},
		],
	};

	async poll(this: IPollFunctions): Promise<INodeExecutionData[][] | null> {
		const events = this.getNodeParameter('events', []) as string[];
		const filters = this.getNodeParameter('filters', {}) as { decision?: string; thread?: string };
		const store = this.getWorkflowStaticData('node') as { cursor?: number };
		const qs: IDataObject = { types: events.join(',') || 'decided', limit: 100 };
		if (filters.decision) qs.decision = filters.decision;
		if (filters.thread) qs.thread = filters.thread;

		let rows: EventRow[] = [];

		if (this.getMode() === 'manual') {
			// Test run in the editor: the latest events as an example, nothing is remembered
			const r = await apiOrThrow(this, 'GET', '/v1/events', { ...qs, after: 0, limit: 200 });
			rows = ((r.events as EventRow[]) ?? []).slice(-5);
		} else {
			if (store.cursor === undefined) {
				// First run after activation: remember "now", replay nothing
				const r = await apiOrThrow(this, 'GET', '/v1/events');
				store.cursor = Number(r.next ?? 0);
				return null;
			}
			// Page through until nothing new is left. The cursor only moves after a page was read successfully.
			for (let page = 0; page < 20; page++) {
				const r = await apiOrThrow(this, 'GET', '/v1/events', { ...qs, after: store.cursor });
				const next: number = Number(r.next ?? store.cursor);
				if (next === store.cursor) break;
				rows.push(...((r.events as EventRow[]) ?? []));
				store.cursor = next;
			}
		}

		if (!rows.length) return null;
		return [rows.map((e) => ({ json: toItem(e) }))];
	}
}

function toItem(e: EventRow): IDataObject {
	const { id, type, at, decision, ...rest } = e;
	const item: IDataObject = { event: { id, type, at }, decision, ...rest };
	if (IMPACT_EVENTS.includes(type)) item.impact = (decision.children as IDataObject[]) ?? [];
	return item;
}
