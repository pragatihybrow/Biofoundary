// Copyright (c) 2025, Pragati Dike and contributors
// For license information, please see license.txt

const BF = "Material Request for Biofoundry";
const BF_API = "biofoundary.biofoundary.doctype.material_request_for_biofoundry.material_request_for_biofoundry.";
const BF_STEPS = ["Request", "BOM & Items", "Work Order", "Material Transfer", "Job Cards"];
const BF_DONE = BF_STEPS.length; 
const bf_esc = (v) => frappe.utils.escape_html(v == null ? "" : String(v));

frappe.ui.form.on(BF, {
    refresh(frm) {
        if (!frm.is_dirty() || frm.bf_doc !== frm.docname) frm.bf_step = null;
        frm.bf_doc = frm.docname;
        frm.bf_states = null;
        frm.toggle_enable(["from_bom", "bom_no"], bf_bom_open(frm));
        frm.toggle_enable(["items"], false);
        bf_styles();
        bf_render(frm);
        bf_summary(frm);
    },
    bom_no: bf_clear_preview,
    quantity: bf_clear_preview,
});

function bf_clear_preview(frm) {
    if (!bf_bom_open(frm) || !(frm.doc.items || []).length) return;
    frm.clear_table("items");
    frm.clear_table("operations");
    frm.refresh_field("items");
    frm.refresh_field("operations");
    bf_render(frm);
}

const BF_COLORS = ["#7c3aed", "#0891b2", "#d97706", "#0d9488", "#db2777", "#059669"];

function bf_styles() {
    if (document.getElementById("bf-style")) return;
    $("head").append(`<style id="bf-style">
    .bf-app { --c:#7c3aed; }
    .bf-hero { background:linear-gradient(120deg, var(--c), #312e81); color:#fff; border-radius:14px; padding:18px 22px; margin-bottom:14px; }
    .bf-hero h4 { color:#fff; margin:0 0 4px; }
    .bf-track { display:flex; gap:8px; margin-bottom:14px; flex-wrap:wrap; }
    .bf-track span { flex:1; min-width:110px; padding:8px; border-radius:20px; text-align:center; background:var(--control-bg); color:var(--text-muted); }
    .bf-track span.done { background:#059669; color:#fff; }
    .bf-track span.on { background:var(--c); color:#fff; font-weight:600; box-shadow:0 0 0 3px color-mix(in srgb, var(--c) 30%, transparent); }
    .bf-page { border:1px solid var(--border-color); border-top:4px solid var(--c); border-radius:12px; padding:6px 18px 18px; background:var(--card-bg); }
    .bf-grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(240px,1fr)); gap:0 16px; }
    .bf-h, .bf-app h6 { font-weight:600; margin:18px 0 10px; padding-left:10px; border-left:4px solid var(--c); }
    .bf-app .table th { background:color-mix(in srgb, var(--c) 14%, var(--card-bg)); }
    .bf-app .table tbody tr:hover { background:color-mix(in srgb, var(--c) 6%, var(--card-bg)); }
    .bf-table td .form-group { margin:0; }
    .bf-app .btn-primary { background:var(--c); border-color:var(--c); color:#fff; }
    .bf-short { color:#dc2626; font-weight:600; }
    .bf-ok { color:#059669; font-weight:600; }
    .bf-note { border-radius:10px; padding:10px 14px; margin:12px 0; background:color-mix(in srgb, #d97706 14%, var(--card-bg)); border-left:4px solid #d97706; }
    .bf-tiles { display:grid; grid-template-columns:repeat(auto-fill,minmax(180px,1fr)); gap:10px; }
    .bf-tile { border-radius:12px; padding:12px 14px; background:color-mix(in srgb, var(--t) 13%, var(--card-bg)); border-left:4px solid var(--t); }
    .bf-tile b { display:block; font-size:16px; word-break:break-word; }
    .bf-badge { padding:2px 10px; border-radius:12px; color:#fff; background:#6b7280; white-space:nowrap; }
    .bf-badge.done { background:#059669; } .bf-badge.current { background:#2563eb; } .bf-badge.rejected { background:#dc2626; }
    </style>`);
}

// same rule as the server: ignore stray spaces in state names
const bf_norm = (state) => (state || "").trim().replace(/\s+/g, " ");

// state groups worked out from the active Workflow (server side), fetched once per refresh
function bf_states(frm) {
    frm.bf_states = frm.bf_states || frappe.xcall(BF_API + "get_workflow_states");
    return frm.bf_states;
}

async function bf_in_group(frm, group) {
    const states = await bf_states(frm);
    return states[group].includes(bf_norm(frm.doc.workflow_state));
}

// material transfer status of the linked Work Order (server side)
async function bf_transfer_status(frm) {
    if (!frm.doc.work_order || frm.is_new()) return null;
    const r = await frappe.call({ method: BF_API + "get_transfer_status", args: { name: frm.docname } });
    return r.message || null;
}

// the ongoing stage, worked out from the document
async function bf_current(frm) {
    const d = frm.doc;
    if (frm.is_new()) return 0;
    if (await bf_in_group(frm, "completed")) return BF_DONE;
    if (d.work_order) {
        const t = await bf_transfer_status(frm);
        // Work Order exists: first move the material to WIP, then run the Job Cards
        return t && !t.ready ? 3 : 4;
    }
    // the BOM stage starts only in "Work In Progress"
    if (!bf_bom_open(frm)) return 0;
    return d.bom_no && (d.items || []).length ? 2 : 1;
}

async function bf_render(frm) {
    const field = frm.fields_dict.process_html;
    if (!field) return;
    if (frm.bf_step == null) frm.bf_step = await bf_current(frm);
    const step = frm.bf_step;
    const $root = $(`<div class="bf-app" style="--c:${BF_COLORS[step]}">
        <div class="bf-hero">
            <h4>${__(step === BF_DONE ? "Completed" : BF_STEPS[step])}</h4>
            <div>${bf_esc([frm.is_new() ? __("New request") : frm.docname, frm.doc.workflow_state].filter(Boolean).join(" | "))}</div>
        </div>
        <div class="bf-track">${BF_STEPS.map((name, i) =>
            `<span data-step="${i}" style="cursor:pointer" class="${i < step ? "done" : i === step ? "on" : ""}">${i < step ? "&#10003;" : i + 1} ${__(name)}</span>`).join("")}</div>
        <div class="bf-page"></div>
    </div>`);
    field.$wrapper.empty().append($root);
    $root.find(".bf-track span").on("click", function () {
        frm.bf_step = Number($(this).data("step"));
        bf_render(frm);
    });
    const $page = $root.find(".bf-page");

    if (step === BF_DONE) {
        $page.append(`<p>${__("This request is completed. See the Summary tab for all details.")}</p>`);
        return;
    }
    await [bf_step_request, bf_step_items, bf_step_work_order, bf_step_transfer, bf_step_job_cards][step](frm, $page);

    if ((step === 0 && frm.doc.docstatus === 0) || (step === 1 && bf_bom_open(frm))) {
        $(`<div class="text-right" style="margin-top:16px"><button type="button" class="btn btn-primary btn-sm">${__("Save")}</button></div>`)
            .appendTo($page).find("button").on("click", () => bf_save(frm));
    }
}

function bf_save(frm) {
    return frm.save(frm.doc.docstatus === 1 ? "Update" : "Save");
}

// BOM can be picked only in "Work In Progress" (draft or submitted), until the Work Order exists
const BF_BOM_FIELDS = ["bom_no", "quantity", "custom_line_of_business"];
const bf_bom_open = (frm) => !frm.is_new() && frm.doc.docstatus < 2
    && frm.doc.workflow_state === "Work In Progress" && !frm.doc.work_order;

/* ---------------------------------------------------------------- controls */

function bf_control($parent, df, value, onchange) {
    const d = Object.assign({}, df, {
        hidden: 0, hidden_due_to_dependency: 0, permlevel: 0, depends_on: "", mandatory_depends_on: "",
        read_only_depends_on: "", onchange: null,
    });
    const control = frappe.ui.form.make_control({ df: d, parent: $('<div></div>').appendTo($parent), render_input: true });
    Promise.resolve(control.set_value(value == null ? "" : value)).then(() => {
        d.onchange = () => {
            const v = control.get_value();
            if (v !== value) { value = v; onchange(v); }
        };
    });
    return control;
}

function bf_fields(frm, $page, title, names, extra = {}) {
    $page.append(`<div class="bf-h">${__(title)}</div>`);
    const $grid = $('<div class="bf-grid"></div>').appendTo($page);
    names.forEach((name) => {
        const df = frappe.meta.get_docfield(BF, name, frm.docname);
        if (!df) return;
        const perm = frm.perm[df.permlevel || 0];
        const state_lock = BF_BOM_FIELDS.includes(name)
            ? !bf_bom_open(frm)
            : frm.doc.docstatus === 1 && !df.allow_on_submit;
        const locked = state_lock || !(perm && perm.write);
        const own = Object.assign({}, df, extra[name] || {});
        if (locked) own.read_only = 1;
        bf_control($grid, own, frm.doc[name], async (v) => {
            await frm.set_value(name, v);
            bf_changed(frm, name);
        });
    });
}

async function bf_changed(frm, name) {
    if (name === "biofoundary_type") {
        frm.clear_table("item_detail");
        bf_render(frm);
    } else if (name === "employee_function") {
        for (const f of ["project_code", "segment", "cost_center"]) await frm.set_value(f, "");
        bf_render(frm);
    } else if (["required_by", "requested_from"].includes(name) && frm.doc.required_by && frm.doc.requested_from) {
        const days = frappe.datetime.get_diff(frm.doc.required_by, frm.doc.requested_from);
        if (days < 0) frappe.msgprint(__("Required By cannot be before the Transaction Date."));
        await frm.set_value("lead_time", days < 0 ? "" : days + " Days");
    }
}

/* ------------------------------------------------------------ 1. request */

async function bf_step_request(frm, $page) {
    const extra = {};
    if (frm.doc.employee_function) {
        const emp = await frappe.db.get_doc("Employee Function", frm.doc.employee_function);
        const lists = {
            project_code: (emp.project_list || []).map((r) => r.projects),
            segment: (emp.table_xlgh || []).map((r) => r.segment),
            cost_center: (emp.cost_center || []).map((r) => r.cost_center),
        };
        for (const [field, all] of Object.entries(lists)) {
            const ids = all.filter(Boolean);
            if (!ids.length) continue;
            extra[field] = { get_query: () => ({ filters: { name: ["in", ids] } }) };
            if (ids.length === 1 && !frm.doc[field] && frm.doc.docstatus === 0) await frm.set_value(field, ids[0]);
        }
    }

    const type = frm.doc.biofoundary_type;
    bf_fields(frm, $page, "Request details", [
        "biofoundary_type",
        type === "Plasmid" && "type_of_synthesis",
        type === "Oligo" && "oligo_type",
        "stages", "employee_function", "project_code", "segment", "cost_center",
        "priority", "required_by", "purpose",
    ].filter(Boolean), extra);

    if (await bf_in_group(frm, "approval")) {
        bf_fields(frm, $page, "Approval", ["production", "assign_to", "standard_timeline"]);
    }
    await bf_table(frm, $page, "item_detail", "Item detail");
}

// editable child table built from the child doctype's own fields
async function bf_table(frm, $page, fieldname, title, columns) {
    const child = frappe.meta.get_docfield(BF, fieldname, frm.docname).options;
    await new Promise((resolve) => frappe.model.with_doctype(child, resolve));

    const skip = ["Section Break", "Column Break", "Tab Break", "Table", "Table MultiSelect", "HTML", "Button"];
    let fields = frappe.get_meta(child).fields.filter((f) => !skip.includes(f.fieldtype) && !f.hidden);
    if (columns) fields = columns.map((c) => fields.find((f) => f.fieldname === c)).filter(Boolean);
    else if (fields.some((f) => f.in_list_view)) fields = fields.filter((f) => f.in_list_view || f.reqd);

    const editable = fieldname !== "items" && frm.doc.docstatus === 0;
    $page.append(`<div class="bf-h">${__(title)}</div>`);
    const $table = $(`<div class="table-responsive" style="overflow:visible">
        <table class="table table-bordered bf-table">
            <thead><tr>${fields.map((f) => `<th>${bf_esc(__(f.label))}</th>`).join("")}<th></th></tr></thead>
            <tbody></tbody>
        </table></div>`).appendTo($page);

    (frm.doc[fieldname] || []).forEach((row) => {
        const $tr = $("<tr></tr>").appendTo($table.find("tbody"));
        fields.forEach((f) => {
            const df = Object.assign({}, f, { label: "", read_only: editable ? f.read_only : 1 });
            bf_control($("<td></td>").appendTo($tr), df, row[f.fieldname],
                (v) => frappe.model.set_value(row.doctype, row.name, f.fieldname, v));
        });
        const $last = $("<td></td>").appendTo($tr);
        if (editable) {
            $(`<button type="button" class="btn btn-xs btn-default">${__("Remove")}</button>`).appendTo($last)
                .on("click", () => {
                    frappe.model.clear_doc(row.doctype, row.name);
                    frm.dirty();
                    bf_render(frm);
                });
        }
    });

    if (editable) {
        $(`<button type="button" class="btn btn-xs btn-default">${__("Add row")}</button>`).appendTo($page)
            .on("click", () => {
                frm.add_child(fieldname);
                frm.dirty();
                bf_render(frm);
            });
    }
}

/* ------------------------------------------------------- 2. BOM & items */

async function bf_step_items(frm, $page) {
    if (!bf_bom_open(frm) && !frm.doc.work_order) {
        $page.append(`<p class="text-muted" style="margin-top:12px">${__("BOM can be selected when the request is in Work In Progress.")}</p>`);
    }
    bf_fields(frm, $page, "Select BOM", ["bom_no", "quantity", "custom_line_of_business"], {
        bom_no: { depends_on: "", get_query: () => ({ filters: { docstatus: 1, is_active: 1 } }) },
        custom_line_of_business: { label: "Item Cost Center", get_query: () => ({ filters: { is_group: 0 } }) },
    });
    if (bf_bom_open(frm)) {
        $(`<button type="button" class="btn btn-sm btn-primary">${__("Get items")}</button>`)
            .appendTo($page).on("click", () => bf_get_items(frm));
    }
    $page.append(`<div class="bf-note">${__("Preview only. The Work Order takes items and quantities from the BOM, and source warehouses from the BOM or item defaults. To change them, correct the BOM or item master. After changing the BOM or quantity, click Get items again.")}</div>`);
    await bf_table(frm, $page, "items", "BOM items (preview)", ["item_code", "item_name", "qty", "uom"]);
}

async function bf_get_items(frm) {
    if (!frm.doc.bom_no || !(flt(frm.doc.quantity) > 0)) {
        frappe.throw(__("Select a BOM and enter a quantity above 0."));
    }
    const bom = await frappe.db.get_doc("BOM", frm.doc.bom_no);
    const r = await frappe.call({
        method: "erpnext.manufacturing.doctype.bom.bom.get_bom_items",
        args: { bom: bom.name, company: bom.company, qty: flt(frm.doc.quantity), fetch_exploded: 1 },
        freeze: true,
    });

    await frm.set_value("from_bom", 1);
    await frm.set_value("company", bom.company);
    frm.clear_table("items");
    (r.message || []).forEach((i) => {
        Object.assign(frm.add_child("items"), {
            item_code: i.item_code, item_name: i.item_name, description: i.description,
            qty: i.qty, transfer_qty: i.qty, uom: i.stock_uom, stock_uom: i.stock_uom,
            conversion_factor: 1, basic_rate: i.rate,
            cost_center: frm.doc.custom_line_of_business,
        });
    });
    frm.clear_table("operations");
    (bom.operations || []).forEach((o) => {
        Object.assign(frm.add_child("operations"), {
            operation: o.operation, workstation: o.workstation, time_in_mins: o.time_in_mins,
            operating_cost: o.operating_cost, description: o.description,
        });
    });
    frm.dirty();
    bf_render(frm);
}

/* --------------------------------------------------------- 3. work order */

function bf_step_work_order(frm, $page) {
    if (frm.doc.work_order) {
        $page.append(`<p>${__("Work Order")}: ${frappe.utils.get_form_link("Work Order", frm.doc.work_order, true)}</p>`);
        $(`<button type="button" class="btn btn-primary btn-sm">${__("Next: Material Transfer")}</button>`)
            .appendTo($page).on("click", () => { frm.bf_step = 3; bf_render(frm); });
        return;
    }
    if (!bf_bom_open(frm)) {
        $page.append(`<p class="text-muted">${__("Work Order can be created when the request is in Work In Progress.")}</p>`);
        return;
    }
    if (!frm.doc.bom_no) {
        $page.append(`<p class="text-muted">${__("Select a BOM in step 2 and save first.")}</p>`);
        return;
    }
    $(`<button type="button" class="btn btn-default btn-sm" style="margin-right:8px">${__("Back to BOM")}</button>`)
        .appendTo($page).on("click", () => { frm.bf_step = 1; bf_render(frm); });
    $(`<button type="button" class="btn btn-primary btn-sm">${__("Create Work Order")}</button>`)
        .appendTo($page).on("click", () => bf_make_work_order(frm));
}

async function bf_make_work_order(frm) {
    if (frm.is_dirty()) {
        frappe.throw(__("Please save the request before creating the Work Order."));
    }
    if (!(flt(frm.doc.quantity) > 0) || !(frm.doc.items || []).length) {
        frappe.throw(__("In step 2, enter a quantity, click Get items and save."));
    }
    // warehouses must belong to the same company as the Work Order (the BOM's company)
    const company = (await frappe.db.get_value("BOM", frm.doc.bom_no, "company")).message.company;
    const warehouse = (fieldname, label) => ({
        fieldname, label, fieldtype: "Link", options: "Warehouse", reqd: 1,
        get_query: () => ({ filters: { company, is_group: 0 } }),
    });
    frappe.prompt([
        { fieldname: "qty", label: __("Qty to Manufacture"), fieldtype: "Float", reqd: 1, read_only: 1, default: flt(frm.doc.quantity) },
        warehouse("fg_warehouse", __("Target Warehouse")),
        warehouse("wip_warehouse", __("Work-in-Progress Warehouse")),
    ], async (v) => {
        const r = await frappe.call({
            method: BF_API + "create_work_order",
            args: { name: frm.docname, qty: v.qty, fg_warehouse: v.fg_warehouse, wip_warehouse: v.wip_warehouse },
            freeze: true,
            freeze_message: __("Creating Work Order..."),
        });
        if (r.message) {
            frappe.show_alert({ message: __("Work Order {0} created", [r.message.work_order]), indicator: "green" });
        }
        // refresh re-detects the stage and moves on
        frm.bf_step = null;
        await frm.reload_doc();
    }, __("Create Work Order"), __("Create"));
}

/* ----------------------------------------------- 4. material transfer */

async function bf_step_transfer(frm, $page) {
    if (!frm.doc.work_order) {
        $page.append(`<p class="text-muted">${__("Create the Work Order in step 3 first.")}</p>`);
        return;
    }
    const t = await bf_transfer_status(frm);
    if (!t) return;
    if (t.restricted) {
        $page.append(`<p class="text-muted">${__("You do not have permission to view the Work Order details.")}</p>`);
        return;
    }

    $page.append(`<div class="bf-h">${__("Transfer material to Work-in-Progress")}</div>`);
    $page.append(`<p>${__("Work Order")}: ${frappe.utils.get_form_link("Work Order", t.work_order, true)}
        &nbsp;|&nbsp; ${__("Work-in-Progress Warehouse")}: <b>${bf_esc(t.wip_warehouse)}</b>
        &nbsp;|&nbsp; ${__("Transferred")}: <b>${flt(t.transferred_qty)} / ${flt(t.qty)}</b></p>`);

    const pending_ratio = t.qty ? flt(t.pending_qty) / flt(t.qty) : 0;
    const rows = (t.items || []).map((i) => {
        const need = flt(i.required_qty) - flt(i.transferred_qty);
        const short = i.available_qty != null && !t.ready && need > 0 && flt(i.available_qty) + 1e-9 < need;
        return `<tr>
            <td>${bf_esc(i.item_code)}<div class="text-muted">${bf_esc(i.item_name)}</div></td>
            <td>${bf_esc(i.source_warehouse)}</td>
            <td>${flt(i.required_qty)} ${bf_esc(i.stock_uom)}</td>
            <td>${flt(i.transferred_qty)}</td>
            <td class="${short ? "bf-short" : ""}">${i.available_qty == null ? "-" : flt(i.available_qty)}</td>
        </tr>`;
    }).join("");
    $page.append(`<div class="table-responsive"><table class="table table-bordered">
        <thead><tr><th>${__("Item")}</th><th>${__("Source Warehouse")}</th><th>${__("Required")}</th>
        <th>${__("Transferred")}</th><th>${__("Available at Source")}</th></tr></thead>
        <tbody>${rows || `<tr><td colspan="5" class="text-muted">${__("No items to transfer.")}</td></tr>`}</tbody></table></div>`);

    const $actions = $('<div style="margin-top:12px"></div>').appendTo($page);
    const go_jobs = () => { frm.bf_step = 4; bf_render(frm); };

    if (t.skip_transfer) {
        $page.append(`<p class="bf-ok">${__("Material transfer is not required for this Work Order.")}</p>`);
        $(`<button type="button" class="btn btn-primary btn-sm">${__("Go to Job Cards")}</button>`).appendTo($actions).on("click", go_jobs);
        return;
    }
    if (t.ready) {
        $page.append(`<p class="bf-ok">&#10003; ${__("All material is in the Work-in-Progress warehouse.")}</p>`);
        $(`<button type="button" class="btn btn-primary btn-sm">${__("Go to Job Cards")}</button>`).appendTo($actions).on("click", go_jobs);
        return;
    }
    if (pending_ratio > 0) {
        $page.append(`<p class="text-muted">${__("Pending quantity to transfer")}: <b>${flt(t.pending_qty)}</b></p>`);
    }
    $(`<button type="button" class="btn btn-primary btn-sm">${__("Transfer Material to WIP")}</button>`)
        .appendTo($actions).on("click", () => bf_transfer_materials(frm, t));
}

function bf_transfer_materials(frm, t) {
    if (frm.is_dirty()) {
        frappe.throw(__("Please save the request before transferring material."));
    }
    frappe.confirm(
        __("Transfer the required material from the source warehouses to {0}?", [t.wip_warehouse]),
        async () => {
            const r = await frappe.call({
                method: BF_API + "transfer_materials",
                args: { name: frm.docname },
                freeze: true,
                freeze_message: __("Creating Stock Entry..."),
            });
            if (r.message) {
                frappe.show_alert({
                    message: __("Stock Entry {0} submitted", [r.message.stock_entry]), indicator: "green",
                });
            }
            // refresh re-detects the stage and moves on to Job Cards
            frm.bf_step = null;
            await frm.reload_doc();
        }
    );
}

/* ---------------------------------------------------------- 5. job cards */

async function bf_step_job_cards(frm, $page) {
    const cards = frm.doc.work_order ? await frappe.db.get_list("Job Card", {
        filters: { work_order: frm.doc.work_order, docstatus: ["<", 2] },
        fields: ["name", "operation", "status", "for_quantity", "total_completed_qty", "job_started"],
        order_by: "creation asc", limit: 100,
    }) : [];
    if (!cards.length) {
        $page.append(`<p class="text-muted">${__("No Job Cards yet. Create the Work Order in step 3.")}</p>`);
        return;
    }
    // only jobs that are still open; finished ones are listed in Summary
    const open = cards.filter((c) => c.status !== "Completed");
    if (!open.length) {
        $page.append(`<p>${__("All jobs are completed. See the Summary tab.")}</p>`);
        return;
    }

    // jobs cannot be started before the material is in the WIP warehouse
    const t = await bf_transfer_status(frm);
    const blocked = !!(t && !t.ready);
    if (blocked) {
        const $note = $(`<div class="bf-note">${__("Material has not been transferred to the Work-in-Progress warehouse yet. Transfer it before starting a job.")}
            <button type="button" class="btn btn-xs btn-default" style="margin-left:10px">${__("Go to Material Transfer")}</button></div>`).appendTo($page);
        $note.find("button").on("click", () => { frm.bf_step = 3; bf_render(frm); });
    }

    const $table = $(`<table class="table table-bordered"><tbody></tbody></table>`).appendTo($page);
    open.forEach((c) => {
        const running = c.status === "Work In Progress" && cint(c.job_started) === 1;
        const partial = !running && flt(c.total_completed_qty) > 0;
        const $tr = $(`<tr>
            <td>${frappe.utils.get_form_link("Job Card", c.name, true)}<div class="text-muted">${bf_esc(c.operation)}</div></td>
            <td>${bf_esc(partial ? __("Partially Completed") : c.status)}</td>
            <td>${flt(c.total_completed_qty)} / ${flt(c.for_quantity)}</td>
            <td></td></tr>`).appendTo($table.find("tbody"));
        const $btn = $(`<button type="button" class="btn btn-xs btn-primary">${__(running ? "Complete job" : "Start job")}</button>`)
            .appendTo($tr.find("td:last")).on("click", () => bf_job_action(frm, c, running));
        if (blocked && !running) $btn.prop("disabled", true);
    });
}

function bf_job_action(frm, card, running) {
    const time = { fieldname: "time", label: __(running ? "End Time" : "Start Time"), fieldtype: "Datetime", reqd: 1, default: frappe.datetime.now_datetime() };
    const pending = flt(card.for_quantity) - flt(card.total_completed_qty);
    const others = running
        ? [
            { fieldname: "qty", label: __("Completed Quantity"), fieldtype: "Float", reqd: 1, default: pending },
            {
                fieldname: "loss", label: __("Process Loss Quantity"), fieldtype: "Float", default: 0,
                description: __("Pending: {0}. Enter loss only when closing the job (completed + loss = pending).", [pending]),
            },
        ]
        : [{ fieldname: "employee", label: __("Operator"), fieldtype: "Link", options: "Employee" }];
    frappe.prompt([time, ...others], async (v) => {
        await frappe.call({
            method: BF_API + (running ? "complete_job_card" : "start_job"),
            args: running
                ? { job_card: card.name, qty: v.qty, end_time: v.time, process_loss_qty: v.loss || 0 }
                : { job_card_name: card.name, start_time: v.time, employee: v.employee },
            freeze: true,
        });
        await frm.reload_doc();
    }, __(running ? "Complete job" : "Start job"));
}

/* ----------------------------------------------- summary: overall data */

function bf_rows(title, head, rows) {
    if (!rows.length) return "";
    const tr = (cells, tag) => `<tr>${cells.map((c) => `<${tag}>${c && c.badge
        ? `<span class="bf-badge ${bf_esc(c.badge)}">${bf_esc(c.text)}</span>`
        : bf_esc(c == null || c === "" ? "-" : c)}</${tag}>`).join("")}</tr>`;
    return `<h6 style="margin-top:20px">${__(title)}</h6><div class="table-responsive">
        <table class="table table-bordered">${head ? `<thead>${tr(head.map((h) => __(h)), "th")}</thead>` : ""}
        <tbody>${rows.map((r) => tr(r, "td")).join("")}</tbody></table></div>`;
}

async function bf_summary(frm) {
    const field = frm.fields_dict.summary_html;
    if (!field) return;
    if (frm.is_new()) return field.$wrapper.html(`<p class="text-muted">${__("Save the request to see the summary.")}</p>`);

    const res = await frappe.call({ method: BF_API + "get_process_data", args: { name: frm.docname } });
    const { summary: s, stages = [] } = res.message || {};
    if (!s) return;
    const r = s.request, jc = s.job_cards, p = s.production;
    const d = frm.doc;

    const overview = [
        ["Workflow State", r.workflow_state], ["Biofoundry Type", r.biofoundry_type], ["Purpose", r.purpose],
        ["Project", r.project_code], ["Cost Center", r.cost_center], ["Priority", r.priority],
        ["Requested By", r.created_by], ["Assigned To", r.assign_to], ["Required By", r.required_by],
        ["Lead Time", r.lead_time], ["BOM", d.bom_no], ["Overall Progress", s.progress.percent + "%"],
        ["Material Transferred", p.work_order ? `${p.transferred_qty} / ${p.qty}` : null],
        ["Produced Qty", p.work_order ? `${p.produced_qty} / ${p.qty}` : null],
        ["Job Cards Completed", `${jc.completed} / ${jc.total}`], ["Time Spent (min)", jc.minutes],
    ].map(([k, v]) => [__(k), v]);

    const history = [];
    stages.forEach((st) => {
        if (!(st.items || []).length) history.push([st.title, "", { badge: st.status, text: st.status }, st.user, st.date]);
        (st.items || []).forEach((i) => history.push(
            [st.title, i.name || i.label, { badge: i.status, text: i.status_text || i.status }, i.user || i.sub, i.date]));
    });

    const tiles = overview.map(([k, v], i) => `<div class="bf-tile" style="--t:${BF_COLORS[i % BF_COLORS.length]}">
        <span class="text-muted">${bf_esc(k)}</span><b>${bf_esc(v == null || v === "" ? "-" : v)}</b></div>`).join("");

    field.$wrapper.html(
        `<div class="bf-app">
        <div class="bf-hero"><h4>${bf_esc(frm.docname)}</h4><div>${s.progress.percent}% ${__("complete")}</div>
            <div class="progress" style="height:8px;margin:10px 0 0"><div class="progress-bar bg-success" style="width:${s.progress.percent}%"></div></div></div>
        <div class="bf-tiles">${tiles}</div>`
        + bf_rows("Item detail rows", ["#", "Details"], (d.item_detail || []).map((x) => [x.idx,
            frappe.get_meta(x.doctype)?.fields.filter((f) => f.in_list_view && x[f.fieldname])
                .map((f) => `${f.label}: ${x[f.fieldname]}`).join(", ")]))
        + bf_rows("BOM items", ["Item", "Qty", "UOM"], (d.items || []).map((x) => [x.item_code, x.qty, x.uom]))
        + bf_rows("Process history", ["Stage", "Document", "Status", "By / Details", "Date"], history)
        + "</div>"
    );
}