import { request } from "../request";

export interface OntologyVersion {
  ontology_id: string;
  workspace_id: string;
  version: number;
  status: string;
  created_by: number;
  created_at: number;
  activated_at: number | null;
}

export interface ActiveOntology extends OntologyVersion {
  definition: Record<string, unknown>;
}

export interface Entity {
  entity_id: string;
  workspace_id: string;
  type_key: string;
  entity_key: string;
  canonical_name: string;
  properties: Record<string, unknown>;
  status: string;
  merged_into: string | null;
  source_kind: string;
  source_ref: string | null;
  version: number;
  created_at: number;
  updated_at: number;
  aliases: string[];
  bindings: Record<string, unknown>[];
}

export interface EntityPage {
  entities: Entity[];
  has_more: boolean;
}

export interface DataQualityReport {
  entity_counts: Record<string, number>;
  duplicates: {
    type_key: string;
    label: string;
    entity_ids: string[];
  }[];
  orphans: { entity_id: string; type_key: string }[];
  dangling_bindings: {
    binding_id: string;
    entity_id: string;
    app_id: string;
    table_key: string;
    row_id: string;
    reason: string;
  }[];
  no_source_types: string[];
  shared_pii: { type_key: string; property: string }[];
}

export interface EntityLink {
  link_id: string;
  relation_key: string;
  src_entity_id: string;
  dst_entity_id: string;
  properties: Record<string, unknown>;
  status: string;
}

function ws(workspaceId: string): string {
  return `/workspaces/${encodeURIComponent(workspaceId)}`;
}

export const ontologyApi = {
  get: (workspaceId: string) =>
    request<ActiveOntology>(`${ws(workspaceId)}/ontology`),
  versions: (workspaceId: string) =>
    request<OntologyVersion[]>(`${ws(workspaceId)}/ontology/versions`),
  save: (
    workspaceId: string,
    definition: Record<string, unknown>,
    activate: boolean,
    allowBreaking = false,
  ) =>
    request<OntologyVersion>(`${ws(workspaceId)}/ontology`, {
      method: "POST",
      body: JSON.stringify({
        definition,
        activate,
        allow_breaking: allowBreaking,
      }),
    }),
  activate: (workspaceId: string, version: number, allowBreaking = false) =>
    request<OntologyVersion>(
      `${ws(workspaceId)}/ontology/${version}/activate`,
      {
        method: "POST",
        body: JSON.stringify({ allow_breaking: allowBreaking }),
      },
    ),
};

export const entitiesApi = {
  list: (
    workspaceId: string,
    options: {
      typeKey?: string;
      query?: string;
      limit?: number;
      offset?: number;
    } = {},
  ) => {
    const params = new URLSearchParams();
    if (options.typeKey) params.set("type_key", options.typeKey);
    if (options.query?.trim()) params.set("q", options.query.trim());
    if (options.limit != null) params.set("limit", String(options.limit));
    if (options.offset != null) params.set("offset", String(options.offset));
    const qs = params.toString();
    return request<EntityPage>(
      `${ws(workspaceId)}/entities${qs ? `?${qs}` : ""}`,
    );
  },
  get: (workspaceId: string, entityId: string) =>
    request<Entity>(
      `${ws(workspaceId)}/entities/${encodeURIComponent(entityId)}`,
    ),
  create: (
    workspaceId: string,
    body: {
      type_key: string;
      properties: Record<string, unknown>;
      aliases?: string[];
    },
  ) =>
    request<Entity>(`${ws(workspaceId)}/entities`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  update: (
    workspaceId: string,
    entityId: string,
    properties: Record<string, unknown>,
    expectedVersion: number,
  ) =>
    request<Entity>(
      `${ws(workspaceId)}/entities/${encodeURIComponent(entityId)}`,
      {
        method: "PATCH",
        body: JSON.stringify({
          properties,
          expected_version: expectedVersion,
        }),
      },
    ),
  remove: (workspaceId: string, entityId: string, force = false) =>
    request<void>(
      `${ws(workspaceId)}/entities/${encodeURIComponent(entityId)}?force=${
        force ? "true" : "false"
      }`,
      { method: "DELETE" },
    ),
  addAlias: (workspaceId: string, entityId: string, alias: string) =>
    request<{ alias_id: string; alias: string }>(
      `${ws(workspaceId)}/entities/${encodeURIComponent(entityId)}/aliases`,
      { method: "POST", body: JSON.stringify({ alias }) },
    ),
  links: (workspaceId: string, entityId: string) =>
    request<EntityLink[]>(
      `${ws(workspaceId)}/entities/${encodeURIComponent(entityId)}/links`,
    ),
  createLink: (
    workspaceId: string,
    body: {
      relation_key: string;
      src_entity_id: string;
      dst_entity_id: string;
    },
  ) =>
    request<EntityLink>(`${ws(workspaceId)}/links`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  removeLink: (workspaceId: string, linkId: string) =>
    request<void>(`${ws(workspaceId)}/links/${encodeURIComponent(linkId)}`, {
      method: "DELETE",
    }),
  dataQuality: (workspaceId: string) =>
    request<DataQualityReport>(`${ws(workspaceId)}/data-quality`),
  merge: (workspaceId: string, winner: string, losers: string[]) =>
    request<Entity>(`${ws(workspaceId)}/entities/merge`, {
      method: "POST",
      body: JSON.stringify({
        winner_entity_id: winner,
        loser_entity_ids: losers,
      }),
    }),
};
