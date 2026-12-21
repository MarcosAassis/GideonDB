// Script da grade, inserido na webview. String.raw preserva as barras do JavaScript.
export const gridClient = String.raw`
    const ROW_HEIGHT = 23;
    const OVERSCAN = 6;
    const FILTER_CAP = 50000;
    const NULL_KEY = "\0";
    const filterBox = document.getElementById("filter");
    const maximizeButton = document.getElementById("maximize");
    let sort = null;
    let filters = new Map();
    let order = null;
    let selection = null;
    let cursor = { row: 0, column: 0 };
    let dragAnchor = null;
    let draft = null;
    let viewKey = "";

    maximizeButton.addEventListener("click", () => {
      const open = document.body.classList.toggle("grid-max");
      maximizeButton.textContent = open ? "Restaurar" : "Maximizar";
      maximizeButton.title = open ? "Mostrar o editor" : "Maximizar grade";
      requestAnimationFrame(() => render(true));
    });
    window.addEventListener("resize", () => { if (page) render(false); });
    grid.addEventListener("keydown", onGridKey);
    wrap.addEventListener("scroll", () => { hideMenu(); render(false); });
    wrap.addEventListener("contextmenu", onContextMenu);
    window.addEventListener("mousemove", onDrag);
    window.addEventListener("mouseup", () => { dragAnchor = null; });

    function showResult(next) {
      page = next;
      sort = null;
      filters = new Map();
      order = null;
      selection = null;
      cursor = { row: 0, column: 0 };
      draft = null;
      notice.textContent = "";
      hideMenu();
      hideFilter();
      wrap.scrollTop = 0;
      buildHeader();
      render(true);
    }
    function appendRows(next) {
      if (!page || !next) return;
      page = Object.assign({}, next, { rows: page.rows.concat(next.rows), durationMs: page.durationMs });
      if (sort || filters.size) rebuildOrder();
      render(true);
    }
    function totalRows() {
      return order ? order.length : page ? page.rows.length : 0;
    }
    function sourceRow(row) {
      return order ? order[row] : row;
    }
    function cellKey(value) {
      return value == null ? NULL_KEY : value;
    }
    function rebuildOrder() {
      if (!page || (!sort && filters.size === 0)) { order = null; return; }
      const indices = [];
      for (let index = 0; index < page.rows.length; index += 1) {
        const row = page.rows[index];
        let keep = true;
        for (const [column, selected] of filters) {
          if (!selected.has(cellKey(row[column]))) { keep = false; break; }
        }
        if (keep) indices.push(index);
      }
      if (sort) {
        indices.sort((left, right) => {
          const a = page.rows[left][sort.column];
          const b = page.rows[right][sort.column];
          if (a == null || b == null) return a == null ? (b == null ? 0 : 1) : -1;
          const compared = String(a).localeCompare(String(b), "pt-BR", { numeric: true });
          return sort.direction === "ascending" ? compared : -compared;
        });
      }
      order = indices;
    }
    function buildHeader() {
      head.replaceChildren();
      if (!page) return;
      const row = document.createElement("tr");
      const corner = document.createElement("th");
      corner.className = "corner";
      const all = document.createElement("button");
      all.type = "button";
      all.textContent = "#";
      all.title = "Selecionar tudo (Ctrl+A)";
      all.setAttribute("aria-label", "Selecionar tudo");
      all.addEventListener("click", selectAll);
      corner.append(all);
      row.append(corner);
      page.columns.forEach((column, index) => {
        const cell = document.createElement("th");
        cell.title = column.dataType || column.name;
        const line = document.createElement("div");
        line.className = "col";
        const name = document.createElement("button");
        name.type = "button";
        name.className = "name";
        name.textContent = column.name;
        name.title = column.name + (column.dataType ? " · " + column.dataType : "");
        name.setAttribute("aria-label", "Selecionar coluna " + column.name);
        name.addEventListener("click", () => selectColumn(index));
        const chevron = document.createElement("button");
        chevron.type = "button";
        chevron.className = "chevron";
        chevron.textContent = "▾";
        chevron.title = "Filtrar e ordenar";
        chevron.setAttribute("aria-label", "Abrir menu da coluna " + column.name);
        chevron.addEventListener("click", (event) => {
          event.stopPropagation();
          openFilter(index, chevron);
        });
        line.append(name, chevron);
        cell.append(line);
        row.append(cell);
      });
      head.append(row);
      paintHeader();
    }
    function paintHeader() {
      if (!head.rows[0]) return;
      [...head.rows[0].cells].forEach((cell, index) => {
        if (index === 0) return;
        const column = index - 1;
        if (filters.has(column)) cell.dataset.filtered = "";
        else delete cell.dataset.filtered;
        cell.setAttribute("aria-sort", sort && sort.column === column ? sort.direction : "none");
        const name = cell.querySelector(".name");
        if (name) name.setAttribute("aria-pressed", columnSelected(column) ? "true" : "false");
      });
    }
    function columnSelected(column) {
      if (selection === "all" || !selection || selection.kind !== "block" || !page) return false;
      const bounds = blockBounds(selection);
      return bounds.c1 === column && bounds.c2 === column && bounds.r1 === 0 && bounds.r2 === totalRows() - 1 && totalRows() > 0;
    }
    function render(force) {
      const ready = Boolean(page && page.columns.length);
      copyButton.disabled = !ready;
      exportButton.disabled = !ready;
      if (!page) return;
      const total = totalRows();
      const height = Math.max(ROW_HEIGHT, wrap.clientHeight - head.offsetHeight);
      const first = Math.max(0, Math.floor(wrap.scrollTop / ROW_HEIGHT));
      const last = Math.min(total, Math.ceil((wrap.scrollTop + height) / ROW_HEIGHT));
      const start = Math.max(0, first - OVERSCAN);
      const end = Math.min(total, last + OVERSCAN);
      const key = start + ":" + end + ":" + total + ":" + page.rows.length;
      if (!force && key === viewKey) { mark(); writeSummary(); return; }
      viewKey = key;
      body.replaceChildren();
      if (start > 0) body.append(spacer(start * ROW_HEIGHT));
      for (let row = start; row < end; row += 1) {
        const line = document.createElement("tr");
        line.style.height = ROW_HEIGHT + "px";
        const index = document.createElement("th");
        index.className = "row-index";
        index.textContent = String(sourceRow(row) + 1);
        index.addEventListener("mousedown", (event) => {
          if (event.button !== 0) return;
          event.preventDefault();
          chooseRow(row);
        });
        line.append(index);
        const source = page.rows[sourceRow(row)] || [];
        page.columns.forEach((_, column) => {
          const cell = document.createElement("td");
          cell.dataset.row = String(row);
          const value = source[column];
          if (value == null) {
            cell.textContent = "NULL";
            cell.classList.add("null");
          } else cell.textContent = value;
          cell.addEventListener("mousedown", onCellDown);
          line.append(cell);
        });
        body.append(line);
      }
      if (end < total) body.append(spacer((total - end) * ROW_HEIGHT));
      mark();
      paintHeader();
      writeSummary();
    }
    function spacer(height) {
      const line = document.createElement("tr");
      line.className = "spacer";
      const cell = document.createElement("td");
      cell.colSpan = (page ? page.columns.length : 0) + 1;
      cell.style.height = height + "px";
      line.append(cell);
      return line;
    }
    function mark() {
      body.querySelectorAll("td[data-row]").forEach((cell) => {
        const row = Number(cell.dataset.row);
        const column = cell.cellIndex - 1;
        cell.classList.toggle("picked", covers(row, column));
        if (cursor.row === row && cursor.column === column) cell.dataset.active = "";
        else delete cell.dataset.active;
      });
    }
    function covers(row, column) {
      if (selection === "all") return true;
      if (!selection) return false;
      if (selection.kind === "row") return selection.row === row;
      const bounds = blockBounds(selection);
      return row >= bounds.r1 && row <= bounds.r2 && column >= bounds.c1 && column <= bounds.c2;
    }
    function blockBounds(block) {
      return {
        r1: Math.min(block.anchor.row, block.focus.row),
        r2: Math.max(block.anchor.row, block.focus.row),
        c1: Math.min(block.anchor.column, block.focus.column),
        c2: Math.max(block.anchor.column, block.focus.column),
      };
    }
    function onCellDown(event) {
      if (event.button !== 0) return;
      const cell = cellFrom(event.target);
      if (!cell) return;
      event.preventDefault();
      hideMenu();
      hideFilter();
      if (event.shiftKey) selectBlock(selection && selection.kind === "block" ? selection.anchor : cursor, cell);
      else {
        dragAnchor = cell;
        cursor = cell;
        selection = null;
        notice.textContent = "";
      }
      grid.focus();
      mark();
      writeSummary();
    }
    function onDrag(event) {
      if (!dragAnchor) return;
      const cell = cellFrom(event.target) || cellFromPoint(event.clientX, event.clientY);
      if (!cell || (cell.row === dragAnchor.row && cell.column === dragAnchor.column)) return;
      selectBlock(dragAnchor, cell);
      nudge(event.clientY);
      mark();
    }
    function cellFrom(target) {
      const cell = target && target.closest ? target.closest("td[data-row]") : null;
      if (!cell || !body.contains(cell)) return null;
      return { row: Number(cell.dataset.row), column: cell.cellIndex - 1 };
    }
    function cellFromPoint(x, y) {
      const total = totalRows();
      if (!page || !total || !page.columns.length) return null;
      const rect = wrap.getBoundingClientRect();
      const row = Math.max(0, Math.min(total - 1, Math.floor((y - rect.top + wrap.scrollTop - head.offsetHeight) / ROW_HEIGHT)));
      let column = 0;
      const cells = head.rows[0] ? head.rows[0].cells : [];
      for (let index = 1; index < cells.length; index += 1) {
        const bounds = cells[index].getBoundingClientRect();
        if (x < bounds.left) break;
        column = index - 1;
        if (x <= bounds.right) break;
      }
      return { row, column: Math.max(0, Math.min(column, page.columns.length - 1)) };
    }
    function nudge(clientY) {
      const rect = wrap.getBoundingClientRect();
      if (clientY > rect.bottom - ROW_HEIGHT) wrap.scrollTop += ROW_HEIGHT * 3;
      else if (clientY < rect.top + head.offsetHeight + ROW_HEIGHT) wrap.scrollTop -= ROW_HEIGHT * 3;
    }
    function selectBlock(anchor, focus) {
      if (anchor.row === focus.row && anchor.column === focus.column) {
        selection = null;
        cursor = focus;
        notice.textContent = "";
        return;
      }
      selection = { kind: "block", anchor, focus };
      cursor = focus;
      const rows = Math.abs(focus.row - anchor.row) + 1;
      const columns = Math.abs(focus.column - anchor.column) + 1;
      notice.textContent = rows.toLocaleString("pt-BR") + "×" + columns.toLocaleString("pt-BR") + " células selecionadas.";
      reveal(focus);
    }
    function selectAll() {
      const total = totalRows();
      if (!page || !total || !page.columns.length) return;
      selection = "all";
      hideMenu();
      hideFilter();
      notice.textContent = total.toLocaleString("pt-BR") + " linhas selecionadas.";
      grid.focus();
      mark();
      paintHeader();
      writeSummary();
    }
    function selectColumn(column) {
      const total = totalRows();
      if (!total) return;
      selection = { kind: "block", anchor: { row: 0, column }, focus: { row: total - 1, column } };
      cursor = { row: 0, column };
      hideMenu();
      hideFilter();
      notice.textContent = summarize(total, visibleValues(column));
      grid.focus();
      mark();
      paintHeader();
      writeSummary();
    }
    function chooseRow(row) {
      selection = { kind: "row", row };
      cursor = { row, column: 0 };
      hideMenu();
      hideFilter();
      notice.textContent = "Linha " + (sourceRow(row) + 1) + " selecionada.";
      grid.focus();
      mark();
      writeSummary();
    }
    function reveal(cell) {
      const top = cell.row * ROW_HEIGHT;
      const bottom = top + ROW_HEIGHT;
      const view = Math.max(ROW_HEIGHT, wrap.clientHeight - head.offsetHeight);
      if (top < wrap.scrollTop) wrap.scrollTop = top;
      else if (bottom > wrap.scrollTop + view) wrap.scrollTop = bottom - view;
    }
    function onGridKey(event) {
      if (event.altKey || event.target !== grid || !page) return;
      const modifier = event.ctrlKey || event.metaKey;
      const total = totalRows();
      const columns = page.columns.length;
      if (!total || !columns) return;
      if (event.key === "Escape" && selection) {
        selection = null;
        notice.textContent = "";
        mark();
        writeSummary();
        return;
      }
      if (event.shiftKey && event.key === " ") {
        event.preventDefault();
        chooseRow(cursor.row);
        return;
      }
      const horizontal = event.key === "ArrowLeft" || event.key === "ArrowRight" || event.key === "Home" || event.key === "End";
      const vertical = event.key === "ArrowUp" || event.key === "ArrowDown";
      if (!horizontal && !vertical) return;
      event.preventDefault();
      let row = cursor.row;
      let column = cursor.column;
      if (event.key === "ArrowUp") row -= 1;
      else if (event.key === "ArrowDown") row += 1;
      else if (event.key === "ArrowLeft") column -= 1;
      else if (event.key === "ArrowRight") column += 1;
      else if (event.key === "Home") { column = 0; if (modifier) row = 0; }
      else if (event.key === "End") { column = columns - 1; if (modifier) row = total - 1; }
      const focus = {
        row: Math.max(0, Math.min(row, total - 1)),
        column: Math.max(0, Math.min(column, columns - 1)),
      };
      if (event.shiftKey) selectBlock(selection && selection.kind === "block" ? selection.anchor : cursor, focus);
      else {
        selection = null;
        notice.textContent = "";
        cursor = focus;
        reveal(focus);
      }
      mark();
      writeSummary();
    }
    function onContextMenu(event) {
      event.preventDefault();
      const cell = cellFrom(event.target) || cellFromPoint(event.clientX, event.clientY);
      if (cell && !covers(cell.row, cell.column)) {
        cursor = cell;
        selection = null;
      }
      hideFilter();
      grid.focus();
      mark();
      openMenu(event.clientX, event.clientY);
    }
    function hideFilter() {
      filterBox.classList.add("hidden");
      filterBox.replaceChildren();
      draft = null;
    }
    function openFilter(column, trigger) {
      if (!page) return;
      if (draft && draft.column === column) { hideFilter(); return; }
      hideMenu();
      const values = distinct(column);
      const active = filters.get(column);
      draft = {
        column,
        search: "",
        values,
        selected: new Set(active || values.map((item) => item.key)),
      };
      paintFilter();
      const bounds = trigger.getBoundingClientRect();
      filterBox.style.left = Math.max(8, Math.min(bounds.left, window.innerWidth - 300)) + "px";
      filterBox.style.top = Math.max(8, Math.min(bounds.bottom, window.innerHeight - 120)) + "px";
      filterBox.classList.remove("hidden");
      filterBox.setAttribute("aria-label", "Filtro da coluna " + page.columns[column].name);
      const search = filterBox.querySelector("input");
      if (search) search.focus();
    }
    function distinct(column, maxRows = FILTER_CAP) {
      const seen = new Set();
      const values = [];
      const limit = Math.min(page.rows.length, maxRows);
      for (let index = 0; index < limit; index += 1) {
        const raw = page.rows[index][column];
        const key = cellKey(raw);
        if (seen.has(key)) continue;
        seen.add(key);
        values.push({ key, label: raw == null ? "(NULL)" : String(raw) });
      }
      values.sort((left, right) => {
        if (left.key === NULL_KEY) return 1;
        if (right.key === NULL_KEY) return -1;
        return left.label.localeCompare(right.label, "pt-BR", { numeric: true });
      });
      return values;
    }
    function loadAllFilterValues() {
      if (!draft || !page) return;
      const values = distinct(draft.column, page.rows.length);
      const active = filters.get(draft.column);
      const selected = new Set(draft.selected);
      const known = new Set(draft.values.map((item) => item.key));
      const term = draft.search.trim().toLowerCase();
      values.forEach((item) => {
        if (known.has(item.key)) return;
        if (term && !item.label.toLowerCase().includes(term)) return;
        if (!filters.has(draft.column) || active.has(item.key)) selected.add(item.key);
      });
      draft.values = values;
      draft.selected = selected;
      paintFilter();
    }
    function visibleDraft() {
      const term = draft.search.trim().toLowerCase();
      if (!term) return draft.values;
      return draft.values.filter((item) => item.label.toLowerCase().includes(term));
    }
    function paintFilter() {
      filterBox.replaceChildren();
      const sortUp = document.createElement("button");
      sortUp.type = "button";
      sortUp.textContent = "Classificação crescente";
      sortUp.addEventListener("click", () => applySort("ascending"));
      const sortDown = document.createElement("button");
      sortDown.type = "button";
      sortDown.textContent = "Classificação decrescente";
      sortDown.addEventListener("click", () => applySort("descending"));
      const sortGroup = document.createElement("div");
      sortGroup.className = "sort";
      sortGroup.setAttribute("role", "group");
      sortGroup.setAttribute("aria-label", "Ordenação");
      sortGroup.append(sortUp, sortDown);
      const filterGroup = document.createElement("div");
      filterGroup.className = "filter-actions";
      filterGroup.setAttribute("role", "group");
      filterGroup.setAttribute("aria-label", "Ações do filtro");
      const additional = filters.has(draft.column)
        ? [...draft.selected].filter((key) => !filters.get(draft.column).has(key)).length
        : 0;
      if (filters.has(draft.column)) {
        const add = action(additional ? "Adicionar (" + additional + ")" : "Adicionar", "", addFilter);
        add.dataset.filterAction = "add";
        add.title = additional
          ? "Adicionar " + additional + " valor(es) à seleção atual"
          : "Nenhum valor novo para adicionar";
        add.disabled = additional === 0;
        filterGroup.append(add);
      }
      const search = document.createElement("input");
      search.type = "search";
      search.placeholder = "Pesquisar";
      search.setAttribute("aria-label", "Pesquisar valores da coluna");
      search.value = draft.search;
      search.addEventListener("input", () => {
        draft.search = search.value;
        const term = draft.search.trim().toLowerCase();
        if (term) draft.selected = new Set(draft.values.filter((item) => item.label.toLowerCase().includes(term)).map((item) => item.key));
        paintFilter();
        const next = filterBox.querySelector("input");
        if (next) { next.focus(); next.selectionStart = next.value.length; }
      });
      const count = document.createElement("span");
      count.textContent = draft.selected.size.toLocaleString("pt-BR") + " selecionado(s)";
      const list = document.createElement("div");
      list.className = "values";
      const shown = visibleDraft();
      const selectedCount = shown.reduce((sum, item) => sum + (draft.selected.has(item.key) ? 1 : 0), 0);
      list.append(check("(Selecionar tudo)", shown.length > 0 && selectedCount === shown.length, selectedCount > 0 && selectedCount < shown.length, (checked) => {
        const term = draft.search.trim().toLowerCase();
        if (checked && term) draft.selected = new Set(shown.map((item) => item.key));
        else shown.forEach((item) => { if (checked) draft.selected.add(item.key); else draft.selected.delete(item.key); });
        paintFilter();
      }));
      shown.forEach((item) => list.append(check(item.label, draft.selected.has(item.key), false, () => {
        if (draft.selected.has(item.key)) draft.selected.delete(item.key);
        else draft.selected.add(item.key);
        paintFilter();
      })));
      if (!shown.length) {
        const empty = document.createElement("p");
        empty.textContent = "Nenhum valor encontrado.";
        list.append(empty);
      }
      const actions = document.createElement("div");
      actions.className = "actions";
      const replace = action("Aplicar filtro", "primary", applyFilter);
      replace.dataset.filterAction = "replace";
      replace.title = "Filtrar só pelos valores marcados";
      actions.append(replace, action("Limpar", "", clearFilter), action("Cancelar", "", () => { hideFilter(); grid.focus(); }));
      const parts = [sortGroup];
      if (filterGroup.childElementCount) parts.push(filterGroup);
      if (page.rows.length > FILTER_CAP) {
        const note = document.createElement("p");
        note.append("Mostrando valores distintos das primeiras " + FILTER_CAP.toLocaleString("pt-BR") + " linhas carregadas. ");
        const load = document.createElement("button");
        load.type = "button";
        load.dataset.filterAction = "load-all";
        load.textContent = "Carregar todos";
        load.addEventListener("click", loadAllFilterValues);
        note.append(load);
        parts.push(search, count, note, list, actions);
        filterBox.append(...parts);
      } else {
        parts.push(search, count, list, actions);
        filterBox.append(...parts);
      }
      filterBox.onkeydown = (event) => {
        if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); hideFilter(); grid.focus(); }
      };
    }
    function check(label, checked, mixed, run) {
      const line = document.createElement("label");
      const input = document.createElement("input");
      input.type = "checkbox";
      input.checked = checked;
      input.indeterminate = mixed;
      input.addEventListener("change", () => run(input.checked));
      const text = document.createElement("span");
      text.textContent = label;
      text.title = label;
      line.append(input, text);
      return line;
    }
    function action(label, className, run) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      if (className) button.className = className;
      button.addEventListener("click", run);
      return button;
    }
    function applySort(direction) {
      sort = { column: draft.column, direction };
      finishViewChange();
    }
    function writeFilter(selected) {
      const every = draft.values.length > 0 && draft.values.every((item) => selected.has(item.key));
      if (every) filters.delete(draft.column);
      else filters.set(draft.column, selected);
      finishViewChange();
    }
    function applyFilter() {
      writeFilter(new Set(draft.selected));
    }
    function addFilter() {
      const selected = new Set(filters.get(draft.column));
      draft.selected.forEach((key) => selected.add(key));
      writeFilter(selected);
    }
    function clearFilter() {
      filters.delete(draft.column);
      finishViewChange();
    }
    function finishViewChange() {
      rebuildOrder();
      selection = null;
      cursor = { row: 0, column: 0 };
      notice.textContent = "";
      hideFilter();
      wrap.scrollTop = 0;
      grid.focus();
      render(true);
    }
    function hideMenu() {
      menu.classList.add("hidden");
      menu.replaceChildren();
    }
    function openMenu(x, y) {
      if (!page || !page.columns.length) return;
      menu.replaceChildren();
      addItem("Selecionar tudo", "Ctrl+A", selectAll);
      menu.append(document.createElement("hr"));
      formats.forEach((item) => addItem("Salvar como " + item[1], "Ctrl+K Ctrl+" + item[2], () => exportAs(item[0])));
      menu.append(document.createElement("hr"));
      addItem("Copiar", "Ctrl+C", () => copyKind("data"));
      addItem("Copiar com cabeçalhos", "Ctrl+Shift+C", () => copyKind("withHeaders"));
      addItem("Copiar cabeçalhos", "Ctrl+Shift+H", () => copyKind("headers"));
      menu.style.left = Math.max(8, Math.min(x, window.innerWidth - 280)) + "px";
      menu.style.top = Math.max(8, Math.min(y, window.innerHeight - 40)) + "px";
      menu.classList.remove("hidden");
    }
    function addItem(label, shortcut, run) {
      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("role", "menuitem");
      const name = document.createElement("span");
      name.textContent = label;
      const keys = document.createElement("kbd");
      keys.textContent = shortcut;
      button.append(name, keys);
      button.addEventListener("mousedown", (event) => event.preventDefault());
      button.addEventListener("click", () => { hideMenu(); run(); });
      menu.append(button);
    }
    function copyKind(kind) {
      if (!page || !page.columns.length) return;
      hideMenu();
      const payload = copyPayload(kind);
      if (!payload) return;
      vscode.postMessage({ type: "copy", text: payload.text, notice: payload.message });
    }
    function copyPayload(kind) {
      const headers = page.columns.map((column) => column.name);
      const quoted = (value) => /[\t\r\n"]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value;
      const tsv = (records) => records.map((line) => line.map(quoted).join("\t")).join("\r\n");
      if (!selection) {
        const value = (page.rows[sourceRow(cursor.row)] || [])[cursor.column] ?? "NULL";
        if (kind === "headers") return { text: headers[cursor.column], message: "Cabeçalhos copiados." };
        if (kind === "withHeaders") return { text: tsv([[headers[cursor.column]], [value]]), message: "Célula e cabeçalho copiados." };
        return { text: value, message: "Célula copiada." };
      }
      const columns = selectedColumns();
      if (kind === "headers") return { text: tsv([columns.map((column) => headers[column])]), message: "Cabeçalhos copiados." };
      let rows = selection === "all" ? visibleRowData() : [];
      if (selection !== "all" && selection.kind === "row") rows = [page.rows[sourceRow(selection.row)] || []];
      else if (selection !== "all") {
        const bounds = blockBounds(selection);
        for (let row = bounds.r1; row <= bounds.r2; row += 1) rows.push(page.rows[sourceRow(row)] || []);
      }
      if (!rows.length) return null;
      const values = rows.map((row) => columns.map((column) => row[column] ?? "NULL"));
      const single = values.length === 1 && values[0].length === 1;
      if (single && kind !== "withHeaders") return { text: values[0][0], message: "Célula copiada." };
      const head = columns.map((column) => headers[column]);
      return {
        text: tsv(kind === "withHeaders" ? [head, ...values] : values),
        message: kind === "withHeaders" && single ? "Célula e cabeçalho copiados." : "Seleção copiada.",
      };
    }
    function selectedColumns() {
      if (!selection || selection === "all" || selection.kind === "row") return page.columns.map((_, index) => index);
      const bounds = blockBounds(selection);
      const columns = [];
      for (let column = bounds.c1; column <= bounds.c2; column += 1) columns.push(column);
      return columns;
    }
    function visibleRowData() {
      const rows = [];
      const total = totalRows();
      for (let row = 0; row < total; row += 1) rows.push(page.rows[sourceRow(row)]);
      return rows;
    }
    function exportAs(kind) {
      hideMenu();
      hideFilter();
      if (!page) return;
      vscode.postMessage({ type: "export", format: kind, columns: page.columns, rows: visibleRowData() });
    }
    function visibleValues(column) {
      const values = [];
      const total = totalRows();
      for (let row = 0; row < total; row += 1) values.push((page.rows[sourceRow(row)] || [])[column] ?? null);
      return values;
    }
    function numberOf(value) {
      if (value == null) return null;
      const text = String(value).trim();
      if (/^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(text)) {
        const parsed = Number(text);
        return Number.isFinite(parsed) ? parsed : null;
      }
      if (/^-?\d{1,3}(?:\.\d{3})+(?:,\d+)?$/.test(text) || /^-?\d+,\d+$/.test(text)) {
        const parsed = Number(text.replaceAll(".", "").replace(",", "."));
        return Number.isFinite(parsed) ? parsed : null;
      }
      return null;
    }
    function summarize(count, values) {
      const rows = count.toLocaleString("pt-BR") + (count === 1 ? " linha" : " linhas");
      let sum = 0;
      let numeric = 0;
      values.forEach((value) => {
        const parsed = numberOf(value);
        if (parsed == null) return;
        sum += parsed;
        numeric += 1;
      });
      if (!numeric) return rows;
      const format = (value) => value.toLocaleString("pt-BR", { maximumFractionDigits: 6 });
      return rows + " · Soma " + format(sum) + " · Média " + format(sum / numeric);
    }
    function selectionValues() {
      if (selection === "all") {
        const values = [];
        visibleRowData().forEach((row) => values.push(...row));
        return { count: totalRows(), values };
      }
      if (selection && selection.kind === "row") {
        return { count: 1, values: page.rows[sourceRow(selection.row)] || [] };
      }
      if (selection && selection.kind === "block") {
        const bounds = blockBounds(selection);
        const values = [];
        for (let row = bounds.r1; row <= bounds.r2; row += 1) {
          const source = page.rows[sourceRow(row)] || [];
          for (let column = bounds.c1; column <= bounds.c2; column += 1) values.push(source[column] ?? null);
        }
        return { count: bounds.r2 - bounds.r1 + 1, values };
      }
      return null;
    }
    function writeSummary() {
      if (!page) return;
      const total = totalRows();
      const time = typeof page.durationMs === "number" ? " · " + page.durationMs.toLocaleString("pt-BR") + " ms" : "";
      const tail = page.truncated ? " · limitado pelo motor" : page.done ? "" : " · carregando…";
      const picked = selectionValues();
      if (picked) {
        summary.textContent = summarize(picked.count, picked.values) + time + tail;
        return;
      }
      const label = total.toLocaleString("pt-BR") + (total === 1 ? " linha" : " linhas");
      const filtered = order ? " filtradas de " + page.rows.length.toLocaleString("pt-BR") : "";
      summary.textContent = label + filtered + time + tail;
    }
`;
