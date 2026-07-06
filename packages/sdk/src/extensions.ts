import type { ExecutionRing } from "@archon/core";
import {
  createChatSendMessageTool,
  createConfluenceTools,
  createDatadogTools,
  createGitHubTools,
  createGitLabTools,
  createJiraTools,
  createMsTeamsTools,
  createPagerDutyTools,
  createSlackTools,
  type ChatConnectorOptions,
  type ChatPlatform,
  type ConfluenceIntegrationOptions,
  type DatadogIntegrationOptions,
  type GitHubIntegrationOptions,
  type GitLabIntegrationOptions,
  type JiraIntegrationOptions,
  type MsTeamsIntegrationOptions,
  type PagerDutyIntegrationOptions,
  type SlackIntegrationOptions
} from "@archon/tool-router";
import type { ExtensionAPI } from "./host.js";

/**
 * First-party extensions (W19-4): each wraps an existing, already-governed
 * `@archon/tool-router` connector as an `ExtensionAPI` factory, so loading
 * them through `ArchonHost.loadExtension` gets the same signature/allowlist/
 * ring verification (W19-3) as a third-party extension would — first-party
 * status is not a governance shortcut.
 */
export type ExtensionFactory = (archon: ExtensionAPI) => void;

export function createGitHubExtension(options: GitHubIntegrationOptions): ExtensionFactory {
  return (archon) => {
    for (const tool of createGitHubTools(options)) {
      archon.registerTool(tool);
    }
  };
}

export function createJiraExtension(options: JiraIntegrationOptions): ExtensionFactory {
  return (archon) => {
    for (const tool of createJiraTools(options)) {
      archon.registerTool(tool);
    }
  };
}

export function createSlackExtension(options: SlackIntegrationOptions): ExtensionFactory {
  return (archon) => {
    for (const tool of createSlackTools(options)) {
      archon.registerTool(tool);
    }
  };
}

export function createGitLabExtension(options: GitLabIntegrationOptions): ExtensionFactory {
  return (archon) => {
    for (const tool of createGitLabTools(options)) {
      archon.registerTool(tool);
    }
  };
}

export function createMsTeamsExtension(options: MsTeamsIntegrationOptions): ExtensionFactory {
  return (archon) => {
    for (const tool of createMsTeamsTools(options)) {
      archon.registerTool(tool);
    }
  };
}

export type ChatExtensionOptions = Omit<ChatConnectorOptions, "platform">;

function createChatExtension(platform: ChatPlatform, options: ChatExtensionOptions): ExtensionFactory {
  return (archon) => {
    archon.registerTool(createChatSendMessageTool({ ...options, platform }));
  };
}

export function createMattermostExtension(options: ChatExtensionOptions): ExtensionFactory {
  return createChatExtension("mattermost", options);
}

export function createRocketChatExtension(options: ChatExtensionOptions): ExtensionFactory {
  return createChatExtension("rocketchat", options);
}

export function createDiscordExtension(options: ChatExtensionOptions): ExtensionFactory {
  return createChatExtension("discord", options);
}

export function createPagerDutyExtension(options: PagerDutyIntegrationOptions): ExtensionFactory {
  return (archon) => {
    for (const tool of createPagerDutyTools(options)) {
      archon.registerTool(tool);
    }
  };
}

export function createDatadogExtension(options: DatadogIntegrationOptions): ExtensionFactory {
  return (archon) => {
    for (const tool of createDatadogTools(options)) {
      archon.registerTool(tool);
    }
  };
}

export function createConfluenceExtension(options: ConfluenceIntegrationOptions): ExtensionFactory {
  return (archon) => {
    for (const tool of createConfluenceTools(options)) {
      archon.registerTool(tool);
    }
  };
}

/**
 * Enumerable descriptor of every first-party extension, for bulk loading,
 * documentation generation, and the cross-provider governance test
 * (`tests/first-party-extensions.test.ts`). `createFactory` accepts a loose
 * `Record<string, unknown>` here purely so the eleven differently-shaped
 * option types can live in one homogeneous array — extension authors should
 * call the strongly-typed `createXExtension` functions above directly
 * (see `docs/extensions/tutorial.md`), not this descriptor list.
 */
export interface FirstPartyExtensionDescriptor {
  name: string;
  minAllowedRing: ExecutionRing;
  createFactory: (options: Record<string, unknown>) => ExtensionFactory;
}

export const FIRST_PARTY_EXTENSIONS: readonly FirstPartyExtensionDescriptor[] = [
  { name: "github", minAllowedRing: 2, createFactory: (options) => createGitHubExtension(options as unknown as GitHubIntegrationOptions) },
  { name: "jira", minAllowedRing: 2, createFactory: (options) => createJiraExtension(options as unknown as JiraIntegrationOptions) },
  { name: "slack", minAllowedRing: 2, createFactory: (options) => createSlackExtension(options as unknown as SlackIntegrationOptions) },
  { name: "gitlab", minAllowedRing: 2, createFactory: (options) => createGitLabExtension(options as unknown as GitLabIntegrationOptions) },
  { name: "ms_teams", minAllowedRing: 2, createFactory: (options) => createMsTeamsExtension(options as unknown as MsTeamsIntegrationOptions) },
  { name: "mattermost", minAllowedRing: 2, createFactory: (options) => createMattermostExtension(options as unknown as ChatExtensionOptions) },
  { name: "rocketchat", minAllowedRing: 2, createFactory: (options) => createRocketChatExtension(options as unknown as ChatExtensionOptions) },
  { name: "discord", minAllowedRing: 2, createFactory: (options) => createDiscordExtension(options as unknown as ChatExtensionOptions) },
  { name: "pagerduty", minAllowedRing: 2, createFactory: (options) => createPagerDutyExtension(options as unknown as PagerDutyIntegrationOptions) },
  { name: "datadog", minAllowedRing: 2, createFactory: (options) => createDatadogExtension(options as unknown as DatadogIntegrationOptions) },
  { name: "confluence", minAllowedRing: 2, createFactory: (options) => createConfluenceExtension(options as unknown as ConfluenceIntegrationOptions) }
];
