import type { Catalog, CatalogDatabase, Connection, Engine } from "@gideondb/contracts";
import {
  ChevronDown,
  ChevronRight,
  Database,
  Folder,
  MoreHorizontal,
  Pencil,
  Plug,
  RefreshCw,
  Star,
  Table2,
  Unplug,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { errorMessage } from "../../app/api";
function quoteIdent(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

function quoteBracket(value: string): string {
  return `[${value.replaceAll("]", "]]")}]`;
}

export function tableQuery(engine: Engine, schema: string, table: string, database?: string): string {
  if (engine === "sqlserver") {
    const tableName = database
      ? `${quoteBracket(database)}.${quoteBracket(schema)}.${quoteBracket(table)}`
      : `${quoteBracket(schema)}.${quoteBracket(table)}`;
    return `SELECT TOP (200) *\nFROM ${tableName}`;
  }
  if (engine === "oracle") {
    return `SELECT *\nFROM ${quoteIdent(schema)}.${quoteIdent(table)}\nFETCH FIRST 200 ROWS ONLY`;
  }
  if (engine === "mysql") {
    const quote = (value: string) => `\`${value.replaceAll("`", "``")}\``;
    return `SELECT *\nFROM ${quote(schema)}.${quote(table)}\nLIMIT 200`;
  }
  return `SELECT *\nFROM ${quoteIdent(schema)}.${quoteIdent(table)}\nLIMIT 200`;
}

export function ConnectionNode({
  connection,
  selected,
  connected,
  expanded,
  catalog,
  tabDatabase,
  catalogStatus,
  catalogError,
  busy,
  favorite,
  onToggleFavorite,
  onOpen,
  onToggle,
  onRefresh,
  onConnect,
  onDisconnect,
  onEdit,
  onTest,
  onDuplicate,
  onDelete,
  onOpenTable,
  onLoadDatabase,
}: {
  connection: Connection;
  selected: boolean;
  connected: boolean;
  expanded: boolean;
  catalog: Catalog | null;
  tabDatabase: string | null;
  catalogStatus: "idle" | "loading" | "ready" | "error";
  catalogError: string | null;
  busy: boolean;
  favorite: boolean;
  onToggleFavorite: () => void;
  onOpen: () => void;
  onToggle: () => void;
  onRefresh: () => void;
  onConnect: () => void;
  onDisconnect: () => void;
  onEdit: () => void;
  onTest: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onOpenTable: (schema: string, table: string, database?: string) => void;
  onLoadDatabase?: (database: string) => Promise<void>;
}) {
  const [menu, setMenu] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menu) {
      return;
    }
    function close(event: PointerEvent) {
      if (!root.current?.contains(event.target as Node)) {
        setMenu(false);
      }
    }
    window.addEventListener("pointerdown", close);
    return () => window.removeEventListener("pointerdown", close);
  }, [menu]);

  const userSchemas = catalog?.schemas.filter((schema) => !schema.system) ?? [];
  const systemSchemas = catalog?.schemas.filter((schema) => schema.system) ?? [];

  return (
    <div className={`server-node${selected ? " selected" : ""}`} ref={root}>
      <div className="conn-row">
        <button
          type="button"
          className="tree-chevron"
          aria-expanded={expanded}
          aria-label={expanded ? `Recolher ${connection.name}` : `Abrir ${connection.name}`}
          onClick={onToggle}
        >
          {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </button>
        <button
          type="button"
          className="conn-main"
          title={`${connection.name} · ${connection.host}:${connection.port}`}
          onClick={onOpen}
        >
          <span className={`status-dot${connected ? " on" : ""}`} title={connected ? "Conectado" : "Desconectado"} />
          <span className="conn-copy">
            <strong>{connection.name}</strong>
            <small>
              {connection.host}:{connection.port}
            </small>
          </span>
        </button>
        <button
          type="button"
          className={`fav-toggle${favorite ? " on" : ""}`}
          title={favorite ? "Remover dos favoritos" : "Favoritar"}
          aria-label={favorite ? `Remover ${connection.name} dos favoritos` : `Favoritar ${connection.name}`}
          aria-pressed={favorite}
          disabled={busy}
          onClick={onToggleFavorite}
        >
          <Star size={14} fill={favorite ? "currentColor" : "none"} />
        </button>
        {selected ? (
          <span className="conn-actions">
            {connected ? (
              <button type="button" title="Desconectar" aria-label="Desconectar" disabled={busy} onClick={onDisconnect}>
                <Unplug size={14} />
              </button>
            ) : (
              <button
                type="button"
                title="Conectar"
                aria-label="Conectar"
                disabled={busy}
                onClick={onConnect}
              >
                <Plug size={14} />
              </button>
            )}
            <button type="button" title="Editar" aria-label="Editar conexão" disabled={busy} onClick={onEdit}>
              <Pencil size={14} />
            </button>
            <button
              type="button"
              title="Atualizar catálogo"
              aria-label="Atualizar catálogo"
              disabled={!connected || busy}
              onClick={onRefresh}
            >
              <RefreshCw size={14} />
            </button>
            <button
              type="button"
              title="Mais ações"
              aria-label="Mais ações"
              aria-expanded={menu}
              onClick={() => setMenu((current) => !current)}
            >
              <MoreHorizontal size={14} />
            </button>
          </span>
        ) : null}
      </div>
      {menu ? (
        <div className="conn-menu" role="menu">
          <button type="button" role="menuitem" disabled={busy} onClick={() => { setMenu(false); onTest(); }}>
            Testar
          </button>
          <button type="button" role="menuitem" disabled={busy} onClick={() => { setMenu(false); onDuplicate(); }}>
            Duplicar
          </button>
          <button type="button" role="menuitem" className="danger" disabled={busy} onClick={() => { setMenu(false); onDelete(); }}>
            Excluir
          </button>
        </div>
      ) : null}
      {expanded ? (
        <div className="cascade">
          {catalogStatus === "loading" ? <p className="cascade-note">Carregando catálogo…</p> : null}
          {catalogStatus === "error" ? <p className="cascade-note error">{catalogError}</p> : null}
          {catalogStatus === "ready" && catalog ? (
            (catalog.databases?.length ?? 0) > 0 ? (
              <DatabaseFolders
                databases={catalog.databases ?? []}
                currentDatabase={tabDatabase ?? catalog.currentDatabase ?? null}
                hasTabDatabase={tabDatabase !== null}
                onOpenTable={onOpenTable}
                onLoadDatabase={onLoadDatabase}
              />
            ) : (
              <>
                <SchemaFolder title="Schemas" schemas={userSchemas} startOpen onOpenTable={onOpenTable} />
                {systemSchemas.length > 0 ? (
                  <SchemaFolder title="Schemas do sistema" schemas={systemSchemas} startOpen={false} onOpenTable={onOpenTable} />
                ) : null}
                {catalog.truncated ? <p className="cascade-note">A lista parou em 4000 tabelas.</p> : null}
              </>
            )
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function TableList({
  schema,
  tables,
  onOpenTable,
}: {
  schema: string;
  tables: string[];
  onOpenTable: (schema: string, table: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [scrollTop, setScrollTop] = useState(0);
  const term = query.trim().toLowerCase();
  const rows = term === "" ? tables : tables.filter((table) => table.toLowerCase().includes(term));
  const virtual = rows.length > 40;
  const rowHeight = 26;
  const view = 260;
  const start = virtual ? Math.max(0, Math.floor(scrollTop / rowHeight) - 4) : 0;
  const count = virtual ? Math.ceil(view / rowHeight) + 8 : rows.length;
  const slice = rows.slice(start, start + count);

  if (tables.length === 0) {
    return <p className="cascade-note">Nenhuma tabela</p>;
  }

  return (
    <div>
      {tables.length > 30 ? (
        <input
          className="table-filter"
          aria-label={`Filtrar tabelas de ${schema}`}
          placeholder="Filtrar tabelas"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setScrollTop(0);
          }}
        />
      ) : null}
      <div
        className={virtual ? "table-scroll" : undefined}
        onScroll={virtual ? (event) => setScrollTop(event.currentTarget.scrollTop) : undefined}
      >
        {virtual ? <div style={{ height: start * rowHeight }} /> : null}
        {slice.map((table) => (
          <button
            key={table}
            type="button"
            className="tree-branch tree-leaf"
            onClick={() => onOpenTable(schema, table)}
          >
            <Table2 size={13} aria-hidden="true" />
            <span>{table}</span>
          </button>
        ))}
        {virtual ? <div style={{ height: Math.max(0, rows.length - start - slice.length) * rowHeight }} /> : null}
        {rows.length === 0 ? <p className="cascade-note">Nenhuma tabela com esse filtro</p> : null}
      </div>
    </div>
  );
}

function DatabaseFolders({
  databases,
  currentDatabase,
  hasTabDatabase,
  onOpenTable,
  onLoadDatabase,
}: {
  databases: CatalogDatabase[];
  currentDatabase: string | null;
  hasTabDatabase: boolean;
  onOpenTable: (schema: string, table: string, database?: string) => void;
  onLoadDatabase?: (database: string) => Promise<void>;
}) {
  const user = databases.filter((item) => !item.system);
  const system = databases.filter((item) => item.system);
  return (
    <>
      <DatabaseFolder
        title="Bancos"
        databases={user}
        startOpen
        currentDatabase={currentDatabase}
        hasTabDatabase={hasTabDatabase}
        onOpenTable={onOpenTable}
        onLoadDatabase={onLoadDatabase}
      />
      {system.length > 0 ? (
        <DatabaseFolder
          title="Bancos do sistema"
          databases={system}
          startOpen={system.some((item) => item.name === currentDatabase)}
          currentDatabase={currentDatabase}
          hasTabDatabase={hasTabDatabase}
          onOpenTable={onOpenTable}
          onLoadDatabase={onLoadDatabase}
        />
      ) : null}
    </>
  );
}

function DatabaseFolder({
  title,
  databases,
  startOpen,
  currentDatabase,
  hasTabDatabase,
  onOpenTable,
  onLoadDatabase,
}: {
  title: string;
  databases: CatalogDatabase[];
  startOpen: boolean;
  currentDatabase: string | null;
  hasTabDatabase: boolean;
  onOpenTable: (schema: string, table: string, database?: string) => void;
  onLoadDatabase?: (database: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(startOpen);
  return (
    <div>
      <button type="button" className="tree-branch" aria-expanded={open} onClick={() => setOpen((current) => !current)}>
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        <Folder size={14} aria-hidden="true" />
        <span>{title}</span>
        <small>{databases.length}</small>
      </button>
      {open
        ? databases.map((database) => (
            <DatabaseNode
              key={database.name}
              database={database}
              current={database.name === currentDatabase}
              hasTabDatabase={hasTabDatabase}
              onOpenTable={onOpenTable}
              onLoadDatabase={onLoadDatabase}
            />
          ))
        : null}
      {open && databases.length === 0 ? <p className="cascade-note">Nenhum banco</p> : null}
    </div>
  );
}

function DatabaseNode({
  database,
  current,
  hasTabDatabase,
  onOpenTable,
  onLoadDatabase,
}: {
  database: CatalogDatabase;
  current: boolean;
  hasTabDatabase: boolean;
  onOpenTable: (schema: string, table: string, database?: string) => void;
  onLoadDatabase?: (database: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(current && database.loaded);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const wasLoaded = useRef(database.loaded);
  const userSchemas = database.schemas.filter((schema) => !schema.system);
  const systemSchemas = database.schemas.filter((schema) => schema.system);

  async function load() {
    if (!onLoadDatabase || database.loaded || loading) {
      return;
    }
    setLoading(true);
    setError(null);
    try {
      await onLoadDatabase(database.name);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (wasLoaded.current && !database.loaded && open) {
      void load();
    }
    wasLoaded.current = database.loaded;
  }, [database.loaded, open]);

  function toggle() {
    const next = !open;
    setOpen(next);
    if (next) {
      void load();
    }
  }

  return (
    <div className="cascade">
      <button type="button" className="tree-branch" aria-expanded={open} onClick={() => void toggle()}>
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        <Database size={14} aria-hidden="true" />
        <span>{database.name}</span>
        {current ? <small>{hasTabDatabase ? "na aba" : "sessão"}</small> : <small>{database.loaded ? database.schemas.length : ""}</small>}
      </button>
      {open && loading ? <p className="cascade-note">Carregando tabelas…</p> : null}
      {open && error ? <p className="cascade-note error">{error}</p> : null}
      {open && database.loaded ? (
        <>
          <SchemaFolder
            title="Schemas"
            schemas={userSchemas}
            startOpen={userSchemas.length > 0}
            onOpenTable={(schema, table) => onOpenTable(schema, table, database.name)}
          />
          {systemSchemas.length > 0 ? (
            <SchemaFolder
              title="Schemas do sistema"
              schemas={systemSchemas}
              startOpen={false}
              onOpenTable={(schema, table) => onOpenTable(schema, table, database.name)}
            />
          ) : null}
          {database.truncated ? <p className="cascade-note">A lista parou em 4000 tabelas.</p> : null}
        </>
      ) : null}
    </div>
  );
}

function SchemaFolder({
  title,
  schemas,
  startOpen,
  onOpenTable,
}: {
  title: string;
  schemas: Catalog["schemas"];
  startOpen: boolean;
  onOpenTable: (schema: string, table: string) => void;
}) {
  const [open, setOpen] = useState(startOpen);
  const [openSchemas, setOpenSchemas] = useState<Record<string, boolean>>(() =>
    schemas.length === 1 && schemas[0] ? { [schemas[0].name]: true } : {},
  );

  return (
    <div>
      <button type="button" className="tree-branch" aria-expanded={open} onClick={() => setOpen((current) => !current)}>
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        <Folder size={14} aria-hidden="true" />
        <span>{title}</span>
        <small>{schemas.length}</small>
      </button>
      {open
        ? schemas.map((schema) => {
            const schemaOpen = openSchemas[schema.name] === true;
            return (
              <div key={schema.name} className="cascade">
                <button
                  type="button"
                  className="tree-branch"
                  aria-expanded={schemaOpen}
                  onClick={() => setOpenSchemas((current) => ({ ...current, [schema.name]: !schemaOpen }))}
                >
                  {schemaOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                  <Folder size={14} aria-hidden="true" />
                  <span>{schema.name}</span>
                  <small>{schema.tables.length}</small>
                </button>
                {schemaOpen ? (
                  <TableList schema={schema.name} tables={schema.tables} onOpenTable={onOpenTable} />
                ) : null}
              </div>
            );
          })
        : null}
      {open && schemas.length === 0 ? <p className="cascade-note">Nenhum schema</p> : null}
    </div>
  );
}
