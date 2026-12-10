import type {
	IAuthenticateGeneric,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

export class DecisionsConnectedApi implements ICredentialType {
	name = 'decisionsConnectedApi';

	displayName = 'DecisionsConnected API';

	icon = {
		light: 'file:decisionsconnected.svg',
		dark: 'file:decisionsconnected.dark.svg',
	} as const;

	documentationUrl = 'https://www.decisionsconnected.com/en/api';

	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			required: true,
			description:
				'The key of an AI participant in your project (starts with dct_). A project owner creates it under Participants. It is shown once.',
		},
		{
			displayName: 'Server URL',
			name: 'baseUrl',
			type: 'string',
			default: 'https://api.decisionsconnected.com',
			description: 'Leave as is. Only change it for a test environment.',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '=Bearer {{$credentials.apiKey}}',
			},
		},
	};

	test: ICredentialTestRequest = {
		request: {
			baseURL: '={{$credentials.baseUrl}}',
			url: '/v1/projects',
		},
	};
}
