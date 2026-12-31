export const openApiDocument = {
	openapi: "3.1.0",
	info: {
		title: "InboxAgents API",
		version: "0.9.0",
		description:
			"Mailbox and transactional sending API. Authenticate with Cloudflare Access as the configured administrator, or with a scoped Bearer API token.",
	},
	servers: [{ url: "/" }],
	components: {
		securitySchemes: {
			bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "ia_" },
			access: { type: "apiKey", name: "Cf-Access-Jwt-Assertion", in: "header" },
		},
		parameters: {
			MessageId: {
				name: "id",
				in: "path",
				required: true,
				schema: { type: "string", format: "uuid" },
			},
		},
		schemas: {
			Error: {
				type: "object",
				required: ["error"],
				properties: {
					error: {
						type: "object",
						required: ["code", "message"],
						properties: {
							code: { type: "string" },
							message: { type: "string" },
						},
					},
				},
			},
			Address: {
				oneOf: [
					{ type: "string", format: "email" },
					{
						type: "object",
						required: ["email"],
						properties: {
							email: { type: "string", format: "email" },
							address: { type: "string", format: "email" },
							name: { type: "string" },
						},
					},
				],
			},
			AttachmentInput: {
				type: "object",
				required: ["filename", "contentBase64"],
				properties: {
					filename: { type: "string" },
					type: { type: "string", example: "application/pdf" },
					disposition: { type: "string", enum: ["attachment", "inline"], default: "attachment" },
					contentId: { type: "string" },
					contentBase64: { type: "string", format: "byte" },
				},
			},
			SendRequest: {
				type: "object",
				properties: {
					to: {
						anyOf: [
							{ $ref: "#/components/schemas/Address" },
							{ type: "array", items: { $ref: "#/components/schemas/Address" } },
						],
					},
					cc: {
						anyOf: [
							{ $ref: "#/components/schemas/Address" },
							{ type: "array", items: { $ref: "#/components/schemas/Address" } },
						],
					},
					bcc: {
						anyOf: [
							{ $ref: "#/components/schemas/Address" },
							{ type: "array", items: { $ref: "#/components/schemas/Address" } },
						],
					},
					from: { $ref: "#/components/schemas/Address" },
					fromName: { type: "string" },
					replyTo: { $ref: "#/components/schemas/Address" },
					reply_to: { $ref: "#/components/schemas/Address" },
					subject: { type: "string" },
					text: { type: "string" },
					html: { type: "string" },
					headers: { type: "object", additionalProperties: { type: "string" } },
					attachments: {
						type: "array",
						maxItems: 32,
						items: { $ref: "#/components/schemas/AttachmentInput" },
					},
				},
			},
			ReplyRequest: {
				type: "object",
				properties: {
					subject: { type: "string" },
					text: { type: "string" },
					html: { type: "string" },
					fromName: { type: "string" },
					cc: {
						anyOf: [
							{ $ref: "#/components/schemas/Address" },
							{ type: "array", items: { $ref: "#/components/schemas/Address" } },
						],
					},
					bcc: {
						anyOf: [
							{ $ref: "#/components/schemas/Address" },
							{ type: "array", items: { $ref: "#/components/schemas/Address" } },
						],
					},
					headers: { type: "object", additionalProperties: { type: "string" } },
					attachments: {
						type: "array",
						maxItems: 32,
						items: { $ref: "#/components/schemas/AttachmentInput" },
					},
				},
			},
			TokenCreateRequest: {
				type: "object",
				required: ["name", "scopes"],
				properties: {
					name: { type: "string", minLength: 1, maxLength: 80 },
					scopes: {
						type: "array",
						items: { type: "string", enum: ["mailbox:read", "mailbox:write", "send"] },
					},
					expiresInDays: { type: "integer", minimum: 1, maximum: 3650 },
				},
			},
		},
		responses: {
			BadRequest: {
				description: "Invalid request",
				content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
			},
			Unauthorized: {
				description: "Missing or invalid credentials",
				content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
			},
			Forbidden: {
				description: "Authenticated identity lacks the required scope",
				content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
			},
			NotFound: {
				description: "Not found",
				content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
			},
		},
	},
	security: [{ bearerAuth: [] }, { access: [] }],
	paths: {
		"/v1/messages": {
			get: {
				summary: "List messages",
				operationId: "listMessages",
				parameters: [
					{
						name: "folder",
						in: "query",
						schema: {
							type: "string",
							enum: ["inbox", "sent", "archive", "trash", "all"],
							default: "inbox",
						},
					},
					{ name: "q", in: "query", schema: { type: "string" } },
					{ name: "recipient", in: "query", schema: { type: "string", format: "email" } },
					{ name: "unread", in: "query", schema: { type: "boolean" } },
					{ name: "starred", in: "query", schema: { type: "boolean" } },
					{
						name: "limit",
						in: "query",
						schema: { type: "integer", minimum: 1, maximum: 100, default: 25 },
					},
					{ name: "offset", in: "query", schema: { type: "integer", minimum: 0, default: 0 } },
				],
				responses: {
					"200": { description: "Messages" },
					"400": { $ref: "#/components/responses/BadRequest" },
					"401": { $ref: "#/components/responses/Unauthorized" },
					"403": { $ref: "#/components/responses/Forbidden" },
				},
			},
		},
		"/v1/messages/{id}": {
			parameters: [{ $ref: "#/components/parameters/MessageId" }],
			get: {
				summary: "Get a message",
				operationId: "getMessage",
				responses: {
					"200": { description: "Message detail" },
					"404": { $ref: "#/components/responses/NotFound" },
				},
			},
			patch: {
				summary: "Update mailbox flags",
				operationId: "updateMessage",
				requestBody: {
					required: true,
					content: {
						"application/json": {
							schema: {
								type: "object",
								properties: {
									read: { type: "boolean" },
									starred: { type: "boolean" },
									archived: { type: "boolean" },
									deleted: { type: "boolean" },
								},
							},
						},
					},
				},
				responses: {
					"200": { description: "Updated message" },
					"400": { $ref: "#/components/responses/BadRequest" },
					"404": { $ref: "#/components/responses/NotFound" },
				},
			},
			delete: {
				summary: "Move to trash, or permanently delete with ?permanent=true",
				operationId: "deleteMessage",
				parameters: [{ name: "permanent", in: "query", schema: { type: "boolean" } }],
				responses: {
					"200": { description: "Trashed message" },
					"204": { description: "Permanently deleted" },
					"404": { $ref: "#/components/responses/NotFound" },
				},
			},
		},
		"/v1/messages/{id}/raw": {
			parameters: [{ $ref: "#/components/parameters/MessageId" }],
			get: {
				summary: "Download raw MIME",
				operationId: "getRawMessage",
				responses: {
					"200": { description: "Raw MIME", content: { "message/rfc822": {} } },
					"404": { $ref: "#/components/responses/NotFound" },
					"409": { description: "Raw MIME not available" },
				},
			},
		},
		"/v1/messages/{id}/attachments/{index}": {
			parameters: [
				{ $ref: "#/components/parameters/MessageId" },
				{ name: "index", in: "path", required: true, schema: { type: "integer", minimum: 0 } },
			],
			get: {
				summary: "Download an attachment",
				operationId: "getAttachment",
				responses: {
					"200": { description: "Attachment bytes" },
					"404": { $ref: "#/components/responses/NotFound" },
				},
			},
		},
		"/v1/messages/{id}/reply": {
			parameters: [{ $ref: "#/components/parameters/MessageId" }],
			post: {
				summary: "Reply to a received message",
				operationId: "replyMessage",
				parameters: [{ name: "Idempotency-Key", in: "header", schema: { type: "string" } }],
				requestBody: {
					required: true,
					content: {
						"application/json": { schema: { $ref: "#/components/schemas/ReplyRequest" } },
					},
				},
				responses: {
					"201": { description: "Sent message" },
					"400": { $ref: "#/components/responses/BadRequest" },
					"404": { $ref: "#/components/responses/NotFound" },
					"409": { description: "Idempotency conflict" },
					"413": { description: "Message too large" },
					"422": { description: "Provider rejected the send" },
					"429": { description: "Sending rate or quota limit" },
					"502": { description: "Email Sending failed" },
					"503": { description: "Email Sending not ready" },
				},
			},
		},
		"/v1/send": {
			post: {
				summary: "Send a transactional email",
				operationId: "sendMessage",
				parameters: [{ name: "Idempotency-Key", in: "header", schema: { type: "string" } }],
				requestBody: {
					required: true,
					content: { "application/json": { schema: { $ref: "#/components/schemas/SendRequest" } } },
				},
				responses: {
					"201": { description: "Sent message" },
					"200": { description: "Already sent for this Idempotency-Key" },
					"400": { $ref: "#/components/responses/BadRequest" },
					"409": { description: "Idempotency conflict" },
					"413": { description: "Message too large" },
					"422": { description: "Provider rejected the send" },
					"429": { description: "Sending rate or quota limit" },
					"502": { description: "Email Sending failed" },
					"503": { description: "Email Sending not ready" },
				},
			},
		},
		"/v1/metrics": {
			get: {
				operationId: "getMetrics",
				security: [{ access: [] }],
				responses: {
					"200": { description: "Aggregate mail and active token counts" },
					"403": { $ref: "#/components/responses/Forbidden" },
				},
			},
		},
		"/v1/tokens/{id}/rotate": {
			parameters: [
				{ name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } },
			],
			post: {
				operationId: "rotateToken",
				security: [{ access: [] }],
				responses: {
					"200": { description: "New credential returned once; old token invalidated" },
					"404": { $ref: "#/components/responses/NotFound" },
					"403": { $ref: "#/components/responses/Forbidden" },
				},
			},
		},
		"/v1/tokens": {
			get: {
				security: [{ access: [] }],
				summary: "List API tokens (Access administrator only)",
				operationId: "listTokens",
				responses: {
					"200": { description: "Token metadata" },
					"403": { $ref: "#/components/responses/Forbidden" },
				},
			},
			post: {
				summary: "Create an API token (Access administrator only; secret returned once)",
				operationId: "createToken",
				security: [{ access: [] }],
				requestBody: {
					required: true,
					content: {
						"application/json": { schema: { $ref: "#/components/schemas/TokenCreateRequest" } },
					},
				},
				responses: {
					"201": { description: "Created token" },
					"400": { $ref: "#/components/responses/BadRequest" },
					"403": { $ref: "#/components/responses/Forbidden" },
				},
			},
		},
		"/v1/tokens/{id}": {
			parameters: [
				{ name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } },
			],
			delete: {
				summary: "Revoke an API token (Access administrator only)",
				operationId: "revokeToken",
				security: [{ access: [] }],
				responses: {
					"204": { description: "Revoked" },
					"404": { $ref: "#/components/responses/NotFound" },
				},
			},
		},
		"/v1/openapi.json": {
			get: {
				summary: "OpenAPI document",
				operationId: "getOpenApi",
				responses: {
					"200": { description: "OpenAPI document", content: { "application/json": {} } },
				},
			},
		},
		"/mcp": {
			post: {
				summary: "MCP Streamable HTTP endpoint (JSON-RPC tools)",
				operationId: "mcp",
				requestBody: {
					required: true,
					content: { "application/json": { schema: { type: "object" } } },
				},
				responses: {
					"200": { description: "JSON-RPC response" },
					"202": { description: "Notification accepted" },
					"400": { description: "Invalid JSON-RPC or protocol version" },
					"401": { $ref: "#/components/responses/Unauthorized" },
					"403": { $ref: "#/components/responses/Forbidden" },
					"405": { description: "No SSE stream offered" },
				},
			},
			get: {
				summary: "No SSE stream is offered by this stateless server",
				responses: { "405": { description: "Method not allowed" } },
			},
			delete: {
				summary: "Sessions cannot be terminated because this server is stateless",
				responses: { "405": { description: "Method not allowed" } },
			},
		},
	},
} as const;
