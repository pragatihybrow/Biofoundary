# Copyright (c) 2025, Pragati Dike and contributors
# For license information, please see license.txt

import frappe
from frappe import _
from frappe.model.document import Document
from frappe.utils import cint, date_diff, flt, get_datetime, get_fullname, now_datetime, today

BF_DOCTYPE = "Material Request for Biofoundry"

POST_APPROVAL_STATES = {
    "Accepted from Oligo Head",
    "Pending from Operator",
    "Work In Progress",
    "Order created",
    "Transfer to QC",
    "Completed",
}


BOM_STAGE_FIELDS = (
    "from_bom", "bom_no", "quantity", "company", "item", "item_name", "uom",
    "items", "operations",
    "custom_line_of_business", "custom_cost_centre", "custom_cc", "custom_person_responsible",
    "work_order", "production_item", "production_quantity", "bom",
    "target_warehouse", "wip_warehouse",
)


class MaterialRequestforBiofoundry(Document):
    def validate_update_after_submit(self):
        before = self.get_doc_before_save()
        if not before or before.get("workflow_state") != "Work In Progress" or before.get("work_order"):
            return super().validate_update_after_submit()

        new_values = {f: self.__dict__.get(f) for f in BOM_STAGE_FIELDS}
        self.__dict__.update({f: before.__dict__.get(f) for f in BOM_STAGE_FIELDS})
        try:
            super().validate_update_after_submit()
        finally:
            self.__dict__.update(new_values)

    def on_update(self):
        _queue_snapshot(self.name)

    def on_update_after_submit(self):
        _queue_snapshot(self.name)


def _build_process_data(doc):
    ctx = _collect_context(doc)
    stages = _build_stages(doc, ctx)
    summary = _build_summary(doc, ctx, stages)
    return {"stages": stages, "summary": summary}


def _store_process_data(doc):
    data = _build_process_data(doc)
    meta = frappe.get_meta(doc.doctype)

    stored = frappe.db.get_value(
        doc.doctype, doc.name,
        [f for f in ("process_data", "summary_data") if meta.has_field(f)],
        as_dict=True,
    ) or {}

    values = {}
    if meta.has_field("process_data"):
        v = frappe.as_json(data["stages"])
        if (stored.get("process_data") or "") != v:
            values["process_data"] = v
    if meta.has_field("summary_data"):
        v = frappe.as_json(data["summary"])
        if (stored.get("summary_data") or "") != v:
            values["summary_data"] = v
    if meta.has_field("process_progress"):
        pct = data["summary"]["progress"]["percent"]
        if flt(doc.get("process_progress")) != flt(pct):
            values["process_progress"] = pct

    if values:
        if meta.has_field("process_synced_on"):
            values["process_synced_on"] = now_datetime()
        doc.db_set(values, update_modified=False)

    data["synced_on"] = _s(doc.get("process_synced_on"))
    return data


def _queue_snapshot(name):
    frappe.enqueue(
        refresh_snapshot,
        queue="short",
        job_id=f"bf-snapshot::{name}",
        deduplicate=True,
        enqueue_after_commit=True,
        name=name,
    )


def refresh_snapshot(name):
    if frappe.db.exists(BF_DOCTYPE, name):
        _store_process_data(frappe.get_doc(BF_DOCTYPE, name))


@frappe.whitelist()
def get_process_data(name, refresh=1):

    doc = frappe.get_doc(BF_DOCTYPE, name)
    doc.check_permission("read")

    if not frappe.utils.cint(refresh) and doc.get("process_data") and doc.get("summary_data"):
        return {
            "stages": frappe.parse_json(doc.process_data),
            "summary": frappe.parse_json(doc.summary_data),
            "synced_on": _s(doc.get("process_synced_on")),
        }
    return _store_process_data(doc)


# ---------------------------------------------------------------------------
# Keep the stored snapshot current when linked documents change
# (wire these up in hooks.py -> doc_events, see notes)
# ---------------------------------------------------------------------------

def _find_requests(doc):
    names = set()

    def by(field, values):
        values = [v for v in values if v]
        if values:
            names.update(
                frappe.get_all(
                    BF_DOCTYPE,
                    filters={field: ["in", values], "docstatus": ["<", 2]},
                    pluck="name",
                )
            )

    def by_material_requests(mrs):
        mrs = [m for m in mrs if m]
        if not mrs:
            return
        by("material_request", mrs)
        if frappe.get_meta("Material Request").has_field("custom_material_request_biofoundary"):
            by(
                "name",
                frappe.get_all(
                    "Material Request",
                    filters={"name": ["in", mrs]},
                    pluck="custom_material_request_biofoundary",
                ),
            )

    dt = doc.doctype
    if dt == "Material Request":
        by_material_requests([doc.name])
    elif dt == "Purchase Order":
        by("name", [doc.get("requested_to")] if doc.meta.has_field("requested_to") else [])
        by_material_requests({i.get("material_request") for i in doc.get("items") or []})
    elif dt == "Stock Entry":
        by("work_order", [doc.get("work_order")])
        by_material_requests({i.get("material_request") for i in doc.get("items") or []})
    elif dt in ("Work Order", "Job Card"):
        by("work_order", [doc.name if dt == "Work Order" else doc.get("work_order")])

    return names


def update_from_linked_doc(doc, method=None):
   
    for name in _find_requests(doc):
        _queue_snapshot(name)


def sync_all_process_data():
    for name in frappe.get_all(BF_DOCTYPE, filters={"docstatus": ["<", 2]}, pluck="name"):
        _store_process_data(frappe.get_doc(BF_DOCTYPE, name))
    frappe.db.commit()


def _sync_for_job_card(job_card_name):
    update_from_linked_doc(frappe.get_doc("Job Card", job_card_name))
    frappe.db.commit()


def _s(value):
    return str(value)[:19] if value else None


def _workflow_events(doc):
    versions = frappe.get_all(
        "Version",
        filters={"ref_doctype": doc.doctype, "docname": doc.name},
        fields=["owner", "creation", "data"],
        order_by="creation asc",
    )

    events = []
    initial_state = None
    for v in versions:
        data = frappe.parse_json(v.data) or {}
        for change in data.get("changed") or []:
            if change and change[0] == "workflow_state":
                if initial_state is None and not events:
                    initial_state = change[1]
                events.append(
                    {"state": change[2], "user": get_fullname(v.owner), "on": v.creation}
                )

    if initial_state:
        events.insert(
            0,
            {"state": initial_state, "user": get_fullname(doc.owner), "on": doc.creation},
        )

   
    state = doc.get("workflow_state")
    if state and (not events or events[-1]["state"] != state):
        events.append(
            {
                "state": state,
                "user": get_fullname(doc.modified_by or doc.owner),
                "on": doc.modified,
            }
        )
    return events


def _collect_context(doc):
    ctx = {"events": _workflow_events(doc)}

    # --- ERPNext Material Requests linked to this biofoundry request ---------
    mr_names = set()
    if doc.get("material_request"):
        mr_names.add(doc.material_request)
    if frappe.get_meta("Material Request").has_field("custom_material_request_biofoundary"):
        mr_names.update(
            frappe.get_all(
                "Material Request",
                filters={"custom_material_request_biofoundary": doc.name, "docstatus": ["<", 2]},
                pluck="name",
            )
        )

    mrs = []
    if mr_names:
        mrs = frappe.get_all(
            "Material Request",
            filters={"name": ["in", list(mr_names)], "docstatus": ["<", 2]},
            fields=[
                "name", "material_request_type", "status", "docstatus",
                "transaction_date", "per_ordered", "per_received",
            ],
            order_by="creation asc",
        )
    mr_list = [m.name for m in mrs]
    ctx["mrs"] = mrs

    # --- Purchase Orders (via MR items, or PO.requested_to link) --------------
    po_names = set()
    if mr_list:
        po_names.update(
            frappe.get_all(
                "Purchase Order Item",
                filters={
                    "material_request": ["in", mr_list],
                    "parenttype": "Purchase Order",
                    "docstatus": ["<", 2],
                },
                pluck="parent",
            )
        )
    if frappe.get_meta("Purchase Order").has_field("requested_to"):
        po_names.update(
            frappe.get_all(
                "Purchase Order",
                filters={"requested_to": doc.name, "docstatus": ["<", 2]},
                pluck="name",
            )
        )

    ctx["pos"] = (
        frappe.get_all(
            "Purchase Order",
            filters={"name": ["in", list(po_names)], "docstatus": ["<", 2]},
            fields=["name", "supplier", "status", "docstatus", "transaction_date", "per_received"],
            order_by="creation asc",
        )
        if po_names
        else []
    )

    # --- Stock Entries (material transfer etc.) ------------------------------
    se_names = set()
    if doc.get("work_order"):
        se_names.update(
            frappe.get_all(
                "Stock Entry",
                filters={"work_order": doc.work_order, "docstatus": ["<", 2]},
                pluck="name",
            )
        )
    if mr_list:
        se_names.update(
            frappe.get_all(
                "Stock Entry Detail",
                filters={
                    "material_request": ["in", mr_list],
                    "parenttype": "Stock Entry",
                    "docstatus": ["<", 2],
                },
                pluck="parent",
            )
        )

    ctx["stes"] = (
        frappe.get_all(
            "Stock Entry",
            filters={"name": ["in", list(se_names)], "docstatus": ["<", 2]},
            fields=["name", "stock_entry_type", "docstatus", "posting_date"],
            order_by="creation asc",
        )
        if se_names
        else []
    )

    # --- Work Order ------------------------------------------------------------
    ctx["wo"] = None
    if doc.get("work_order") and frappe.db.exists("Work Order", doc.work_order):
        ctx["wo"] = frappe.db.get_value(
            "Work Order",
            doc.work_order,
            [
                "name", "status", "qty", "produced_qty", "production_item", "docstatus",
                "planned_start_date", "actual_start_date", "actual_end_date",
                "material_transferred_for_manufacturing", "skip_transfer",
            ],
            as_dict=True,
        )

    # --- Job Cards + their time logs ------------------------------------------
    ctx["jcs"] = []
    ctx["jc_logs"] = {}
    if ctx["wo"]:
        jcs = frappe.get_all(
            "Job Card",
            filters={"work_order": ctx["wo"].name, "docstatus": ["<", 2]},
            fields=[
                "name", "operation", "workstation", "status", "for_quantity",
                "total_completed_qty", "actual_start_date", "actual_end_date",
            ],
            order_by="creation asc",
        )
        ctx["jcs"] = jcs
        ctx["jc_logs"] = _job_card_logs([j.name for j in jcs])

    return ctx


def _job_card_logs(jc_names):
    """{job_card: {"employees": [...], "minutes": float}}"""
    if not jc_names:
        return {}

    meta = frappe.get_meta("Job Card Time Log")
    has_employee = meta.has_field("employee")
    fields = ["parent", "time_in_mins"] + (["employee"] if has_employee else [])
    rows = frappe.get_all(
        "Job Card Time Log",
        filters={"parent": ["in", jc_names], "parenttype": "Job Card"},
        fields=fields,
        order_by="from_time asc",
    )

    emp_names = {}
    if has_employee:
        ids = {r.employee for r in rows if r.get("employee")}
        if ids:
            emp_names = {
                e.name: e.employee_name
                for e in frappe.get_all(
                    "Employee",
                    filters={"name": ["in", list(ids)]},
                    fields=["name", "employee_name"],
                )
            }

    out = {}
    for r in rows:
        d = out.setdefault(r.parent, {"employees": [], "minutes": 0.0})
        d["minutes"] += flt(r.time_in_mins)
        emp = r.get("employee")
        if emp:
            label = emp_names.get(emp) or emp
            if label not in d["employees"]:
                d["employees"].append(label)
    return out


# ---------------------------------------------------------------------------
# Stages (Process tab)
# ---------------------------------------------------------------------------

def _roll_up(items):
    """Overall status of a step from the status of its linked documents."""
    if not items:
        return "pending"
    statuses = [i["status"] for i in items]
    if "rejected" in statuses:
        return "rejected"
    if all(s == "done" for s in statuses):
        return "done"
    return "current"


def _build_stages(doc, ctx):
    wo = ctx["wo"]
    events = ctx["events"]
    state = doc.get("workflow_state") or ""
    stages = []

    # 1. Request raised -------------------------------------------------------
    meta = []
    for label, value in (
        ("Type", doc.get("biofoundary_type")),
        ("Synthesis", doc.get("type_of_synthesis")),
        ("Project", doc.get("project_code")),
        ("Priority", doc.get("priority")),
        ("Required by", _s(doc.get("required_by"))),
    ):
        if value:
            meta.append({"label": label, "value": value})

    stages.append(
        {
            "key": "request",
            "title": "Request Raised",
            "status": "done",
            "date": _s(doc.creation),
            "user": doc.get("full_name") or get_fullname(doc.get("created_by") or doc.owner),
            "text": doc.get("purpose"),
            "meta": meta,
            "items": [],
        }
    )

    # 2. Approval & workflow ---------------------------------------------------
    wf_items = []
    for idx, ev in enumerate(events):
        is_last = idx == len(events) - 1
        if "reject" in (ev["state"] or "").lower():
            status = "rejected"
        elif not is_last or ev["state"] == "Completed":
            status = "done"
        else:
            status = "current"
        wf_items.append(
            {
                "label": ev["state"],
                "status": status,
                "status_text": "",
                "user": ev["user"],
                "date": _s(ev["on"]),
            }
        )

    if wf_items and wf_items[-1]["status"] == "rejected":
        wf_status = "rejected"
    elif state in POST_APPROVAL_STATES or wo:
        wf_status = "done"
    else:
        wf_status = "current"

    stages.append(
        {
            "key": "workflow",
            "title": "Approval & Workflow",
            "status": wf_status,
            "text": f"Current state: {state}" if state else None,
            "meta": [],
            "items": wf_items,
        }
    )

    # 3. Material planning (ERPNext MR -> PO -> stock transfer) -----------------
    mat_items = []
    for m in ctx["mrs"]:
        received = flt(m.per_received)
        if m.status in ("Received", "Transferred", "Issued") or received >= 100:
            status = "done"
        elif m.docstatus == 0:
            status = "pending"
        else:
            status = "current"
        mat_items.append(
            {
                "doctype": "Material Request",
                "name": m.name,
                "label": "Material Request",
                "status": status,
                "status_text": m.status or "Draft",
                "sub": f"{m.material_request_type or ''} · {received:.0f}% received",
                "date": _s(m.transaction_date),
            }
        )
    for p in ctx["pos"]:
        received = flt(p.per_received)
        if received >= 100 or p.status == "Completed":
            status = "done"
        elif p.docstatus == 0:
            status = "pending"
        else:
            status = "current"
        mat_items.append(
            {
                "doctype": "Purchase Order",
                "name": p.name,
                "label": "Purchase Order",
                "status": status,
                "status_text": p.status or "Draft",
                "sub": f"{p.supplier or ''} · {received:.0f}% received",
                "date": _s(p.transaction_date),
            }
        )
    for s in ctx["stes"]:
        mat_items.append(
            {
                "doctype": "Stock Entry",
                "name": s.name,
                "label": "Stock Entry",
                "status": "done" if s.docstatus == 1 else "pending",
                "status_text": "Submitted" if s.docstatus == 1 else "Draft",
                "sub": s.stock_entry_type or "",
                "date": _s(s.posting_date),
            }
        )

    if mat_items:
        mat_status = _roll_up(mat_items)
    else:
        mat_status = "skipped" if wo else "pending"

    stages.append(
        {
            "key": "materials",
            "title": "Material Planning & Procurement",
            "status": mat_status,
            "text": None if mat_items else "No linked Material Request / Purchase Order / Stock Entry",
            "meta": [],
            "items": mat_items,
        }
    )

    # 4. Work order -------------------------------------------------------------
    wo_items = []
    if wo:
        if wo.status == "Completed":
            status = "done"
        elif wo.status in ("Stopped", "Cancelled"):
            status = "rejected"
        elif wo.status == "Not Started" or wo.docstatus == 0:
            status = "pending"
        else:
            status = "current"
        wo_items.append(
            {
                "doctype": "Work Order",
                "name": wo.name,
                "label": wo.production_item or "Work Order",
                "status": status,
                "status_text": wo.status or "Draft",
                "sub": (
                    f"Produced {flt(wo.produced_qty):g} / {flt(wo.qty):g}"
                    f" · Material transferred {flt(wo.material_transferred_for_manufacturing):g} / {flt(wo.qty):g}"
                ),
                "date": _s(wo.actual_start_date or wo.planned_start_date),
                "end": _s(wo.actual_end_date),
            }
        )

    stages.append(
        {
            "key": "work_order",
            "title": "Work Order",
            "status": _roll_up(wo_items),
            "text": None if wo_items else "Work Order not created yet",
            "meta": [],
            "items": wo_items,
        }
    )

    # 5. Job cards (operation wise) ------------------------------------------------
    jc_items = []
    for j in ctx["jcs"]:
        log = ctx["jc_logs"].get(j.name) or {}
        if j.status == "Completed":
            status = "done"
        elif j.status == "Work In Progress":
            status = "current"
        elif j.status == "Cancelled":
            status = "rejected"
        else:
            status = "pending"

        sub = [f"Qty {flt(j.total_completed_qty):g} / {flt(j.for_quantity):g}"]
        if j.workstation:
            sub.append(j.workstation)
        if log.get("employees"):
            sub.append(", ".join(log["employees"]))
        if log.get("minutes"):
            sub.append(f"{log['minutes']:.0f} min")

        jc_items.append(
            {
                "doctype": "Job Card",
                "name": j.name,
                "label": j.operation or "Job Card",
                "status": status,
                "status_text": j.status,
                "sub": " · ".join(sub),
                "date": _s(j.actual_start_date),
                "end": _s(j.actual_end_date),
            }
        )

    stages.append(
        {
            "key": "job_cards",
            "title": "Job Cards (Operations)",
            "status": _roll_up(jc_items),
            "text": None if jc_items else "No Job Cards yet",
            "meta": [],
            "items": jc_items,
        }
    )

    # 6. Completed -------------------------------------------------------------------
    done_on = None
    if state == "Completed" and events:
        done_on = _s(events[-1]["on"])
    stages.append(
        {
            "key": "completed",
            "title": "Completed",
            "status": "done" if state == "Completed" else "pending",
            "date": done_on,
            "meta": [],
            "items": [],
        }
    )

    return stages


# ---------------------------------------------------------------------------
# Summary tab
# ---------------------------------------------------------------------------

def _pct(part, whole):
    return round(flt(part) / flt(whole) * 100, 1) if flt(whole) else 0


def _build_summary(doc, ctx, stages):
    wo = ctx["wo"]
    jcs = ctx["jcs"]
    state = doc.get("workflow_state") or ""

    required_by = doc.get("required_by")
    days_left = None
    if required_by:
        days_left = date_diff(required_by, today())

    done_stages = len([s for s in stages if s["status"] in ("done", "skipped")])

    jc_total = len(jcs)
    jc_done = len([j for j in jcs if j.status == "Completed"])
    jc_wip = len([j for j in jcs if j.status == "Work In Progress"])
    minutes = sum(v.get("minutes", 0) for v in ctx["jc_logs"].values())

    starts = [get_datetime(j.actual_start_date) for j in jcs if j.actual_start_date]
    ends = [get_datetime(j.actual_end_date) for j in jcs if j.actual_end_date]

    po_received = [flt(p.per_received) for p in ctx["pos"]]

    return {
        "request": {
            "name": doc.name,
            "workflow_state": state,
            "biofoundry_type": doc.get("biofoundary_type"),
            "type_of_synthesis": doc.get("type_of_synthesis"),
            "oligo_type": doc.get("oligo_type"),
            "stage": doc.get("stages"),
            "project_code": doc.get("project_code"),
            "cost_center": doc.get("cost_center"),
            "priority": doc.get("priority"),
            "production": doc.get("production"),
            "purpose": doc.get("purpose"),
            "created_by": doc.get("full_name") or get_fullname(doc.get("created_by") or doc.owner),
            "assign_to": get_fullname(doc.assign_to) if doc.get("assign_to") else None,
            "requested_on": _s(doc.get("requested_from") or doc.creation),
            "required_by": _s(required_by),
            "acceptance_date": _s(doc.get("acceptance_date")),
            "lead_time": doc.get("lead_time"),
            "requested_lead_time": doc.get("requested_lead_time"),
            "days_left": days_left,
            "overdue": bool(days_left is not None and days_left < 0 and state != "Completed"),
        },
        "progress": {
            "done": done_stages,
            "total": len(stages),
            "percent": _pct(done_stages, len(stages)),
        },
        "request_lines": {
            "items": len(doc.get("item_detail") or []),
            "raw_materials": len(doc.get("raw_materials") or []),
        },
        "procurement": {
            "material_requests": len(ctx["mrs"]),
            "purchase_orders": len(ctx["pos"]),
            "stock_entries": len(ctx["stes"]),
            "po_received_percent": round(sum(po_received) / len(po_received), 1) if po_received else None,
        },
        "production": {
            "work_order": wo.name if wo else None,
            "work_order_status": wo.status if wo else None,
            "item": wo.production_item if wo else None,
            "qty": flt(wo.qty) if wo else 0,
            "transferred_qty": flt(wo.material_transferred_for_manufacturing) if wo else 0,
            "produced_qty": flt(wo.produced_qty) if wo else 0,
            "percent": _pct(wo.produced_qty, wo.qty) if wo else 0,
        },
        "job_cards": {
            "total": jc_total,
            "completed": jc_done,
            "in_progress": jc_wip,
            "open": jc_total - jc_done - jc_wip,
            "percent": _pct(jc_done, jc_total),
            "minutes": round(minutes, 1),
            "first_start": _s(min(starts)) if starts else None,
            "last_end": _s(max(ends)) if ends and jc_done == jc_total else None,
        },
    }


# ---------------------------------------------------------------------------
# Material transfer: source warehouse -> Work-in-Progress warehouse
# ---------------------------------------------------------------------------

def _transfer_info(work_order):
    wo = frappe.db.get_value(
        "Work Order",
        work_order,
        [
            "name", "qty", "status", "docstatus", "skip_transfer",
            "material_transferred_for_manufacturing", "wip_warehouse",
        ],
        as_dict=True,
    )
    if not wo:
        frappe.throw(_("Work Order {0} not found").format(work_order))

    rows = frappe.get_all(
        "Work Order Item",
        filters={"parent": wo.name, "parenttype": "Work Order", "include_item_in_manufacturing": 1},
        fields=["item_code", "item_name", "source_warehouse", "required_qty", "transferred_qty", "stock_uom"],
        order_by="idx asc",
    )
    items = []
    for r in rows:
        available = 0
        if r.source_warehouse:
            available = flt(
                frappe.db.get_value(
                    "Bin", {"item_code": r.item_code, "warehouse": r.source_warehouse}, "actual_qty"
                )
            )
        items.append(
            {
                "item_code": r.item_code,
                "item_name": r.item_name,
                "source_warehouse": r.source_warehouse,
                "required_qty": flt(r.required_qty),
                "transferred_qty": flt(r.transferred_qty),
                "available_qty": available,
                "stock_uom": r.stock_uom,
            }
        )

    transferred = flt(wo.material_transferred_for_manufacturing)
    qty = flt(wo.qty)
    skip = bool(cint(wo.skip_transfer))
    return {
        "work_order": wo.name,
        "work_order_status": wo.status,
        "docstatus": wo.docstatus,
        "wip_warehouse": wo.wip_warehouse,
        "qty": qty,
        "transferred_qty": transferred,
        "pending_qty": max(qty - transferred, 0),
        "skip_transfer": skip,
        "ready": skip or transferred >= qty,
        "items": items,
    }


@frappe.whitelist()
def get_transfer_status(name):
    doc = frappe.get_doc(BF_DOCTYPE, name)
    doc.check_permission("read")
    if not doc.get("work_order"):
        return None
    return _transfer_info(doc.work_order)


def _fill_dimensions(se, doc):
    wanted = {
        "cost centre": doc.get("cost_center"),
        "cost center": doc.get("cost_center"),
        "project": doc.get("project_code"),
        "segment": doc.get("segment"),
    }
    for df in frappe.get_meta("Stock Entry").fields:
        label = (df.label or "").strip().lower()
        if wanted.get(label) and df.fieldtype in ("Link", "Data", "Select"):
            se.set(df.fieldname, wanted[label])

    for row in se.get("items") or []:
        if doc.get("cost_center") and not row.get("cost_center"):
            row.cost_center = doc.cost_center
        if doc.get("project_code") and not row.get("project"):
            row.project = doc.project_code



@frappe.whitelist(methods=["POST"])
def transfer_materials(name):
    frappe.db.commit()
    locked = frappe.db.sql(
        f"SELECT work_order FROM `tab{BF_DOCTYPE}` WHERE name = %s FOR UPDATE",
        (name,),
        as_dict=True,
    )
    if not locked:
        frappe.throw(_("Biofoundry request {0} not found.").format(name))

    work_order = locked[0].work_order
    if work_order:
        frappe.db.sql(
            "SELECT name FROM `tabWork Order` WHERE name = %s FOR UPDATE",
            (work_order,),
        )

    doc = frappe.get_doc(BF_DOCTYPE, name)
    doc.check_permission("read")
    frappe.has_permission("Stock Entry", "create", throw=True)

    if not work_order:
        frappe.throw(_("Create the Work Order first."))
    info = _transfer_info(work_order)

    if info["docstatus"] != 1:
        frappe.throw(_("Work Order {0} is not submitted.").format(work_order))
    if info["work_order_status"] in ("Stopped", "Cancelled", "Completed"):
        frappe.throw(_("Work Order {0} is {1}.").format(work_order, info["work_order_status"]))
    if info["skip_transfer"]:
        frappe.throw(_("Material transfer is not required for this Work Order."))
    if info["pending_qty"] <= 0:
        frappe.throw(_("All material is already transferred for this Work Order."))
    if not info["wip_warehouse"]:
        frappe.throw(_("Set a Work-in-Progress Warehouse on the Work Order."))

    from erpnext.manufacturing.doctype.work_order.work_order import make_stock_entry

    pending_qty = info["pending_qty"]
    se = frappe.get_doc(
        make_stock_entry(work_order, "Material Transfer for Manufacture", pending_qty)
    )
    if not se.get("items"):
        frappe.throw(_("No items found to transfer for Work Order {0}.").format(work_order))

    _fill_dimensions(se, doc)
    se.insert()
    se.submit()

    _queue_snapshot(name)
    frappe.db.commit()

    return {"stock_entry": se.name, "transferred_qty": pending_qty}


@frappe.whitelist(methods=["POST"])
def create_work_order(name, qty, fg_warehouse, wip_warehouse):
    from erpnext.manufacturing.doctype.work_order.work_order import make_work_order

    doc = frappe.get_doc(BF_DOCTYPE, name, for_update=True)
    doc.check_permission("write")
    frappe.has_permission("Work Order", "create", throw=True)
    frappe.has_permission("Work Order", "submit", throw=True)

    if doc.get("work_order"):
        frappe.throw(_("Work Order {0} already exists for this request.").format(doc.work_order))
    if doc.docstatus == 2 or doc.get("workflow_state") != "Work In Progress":
        frappe.throw(_("Work Order can be created only when the request is in Work In Progress."))
    if not doc.get("bom_no"):
        frappe.throw(_("Select a BOM and save the request first."))

    qty = flt(qty)
    if qty <= 0:
        frappe.throw(_("Qty to Manufacture must be greater than 0."))

    bom = frappe.db.get_value("BOM", doc.bom_no, ["item", "company", "docstatus", "is_active"], as_dict=True)
    if not bom or bom.docstatus != 1 or not bom.is_active:
        frappe.throw(_("BOM {0} is not submitted and active.").format(doc.bom_no))

    # qty=0 so that nothing is fetched before the BOM's company is set
    wo = make_work_order(bom_no=doc.bom_no, item=bom.item, qty=0)
    wo.update(
        {
            "company": bom.company,
            "project": doc.get("project_code"),
            "qty": qty,
            "use_multi_level_bom": 1,
            "fg_warehouse": fg_warehouse,
            "wip_warehouse": wip_warehouse,
        }
    )
    wo.get_items_and_operations_from_bom()
    wo.insert()
    wo.submit()

    doc.update(
        {
            "work_order": wo.name,
            "production_item": wo.production_item,
            "production_quantity": wo.qty,
            "bom": wo.bom_no,
            "target_warehouse": wo.fg_warehouse,
            "wip_warehouse": wo.wip_warehouse,
        }
    )
    doc.save()

    return {"work_order": wo.name}


def _check_material_transferred(job_card):
    if not job_card.get("work_order"):
        return
    info = _transfer_info(job_card.work_order)
    if not info["ready"]:
        frappe.throw(
            _("Material for Work Order {0} is not transferred to the Work-in-Progress warehouse yet "
              "({1} / {2}). Transfer the material before starting the job.").format(
                info["work_order"], f"{info['transferred_qty']:g}", f"{info['qty']:g}"
            )
        )


# ---------------------------------------------------------------------------
# Job Card actions
# ---------------------------------------------------------------------------

def _open_time_log(job_card):
    return next((log for log in reversed(job_card.get("time_logs") or []) if not log.to_time), None)


def reset_draft_process_loss(doc, method=None):

    if doc.docstatus != 0 or not doc.flags.bf_keep_zero_loss or not doc.get("work_order"):
        return

    if frappe.db.exists(BF_DOCTYPE, {"work_order": doc.work_order, "docstatus": ["<", 2]}):
        doc.process_loss_qty = 0


@frappe.whitelist(methods=["POST"])
def start_job(job_card_name, start_time, employee=None):
    """Start (or resume) a Job Card by adding a time log."""
    job_card = frappe.get_doc("Job Card", job_card_name)

    if job_card.docstatus != 0:
        frappe.throw(_("Job Card {0} is already submitted or cancelled.").format(job_card.name))

    _check_material_transferred(job_card)

    if _open_time_log(job_card):
        frappe.throw(_("Job Card {0} is already running.").format(job_card.name))

    start_time = get_datetime(start_time)
    job_card.append("time_logs", {"from_time": start_time, "employee": employee, "completed_qty": 0})
    job_card.job_started = 1
    if not job_card.actual_start_date:
        job_card.actual_start_date = start_time

    job_card.flags.bf_keep_zero_loss = True
    job_card.save(ignore_version=True)
    frappe.db.commit()

    _sync_for_job_card(job_card.name)

    return {"status": job_card.status, "actual_start_date": job_card.actual_start_date}


@frappe.whitelist(methods=["POST"])
def complete_job_card(job_card, qty: float, end_time: str, process_loss_qty: float = 0):
    
    jc = frappe.get_doc("Job Card", job_card)

    if jc.docstatus != 0:
        frappe.throw(_("Job Card {0} is already submitted or cancelled.").format(jc.name))

    log = _open_time_log(jc)
    if not log:
        frappe.throw(_("Start the job first."))

    end_time = get_datetime(end_time)
    qty = flt(qty, jc.precision("total_completed_qty"))
    loss = flt(process_loss_qty, jc.precision("process_loss_qty"))
    remaining = flt(jc.for_quantity) - flt(jc.total_completed_qty)

    if qty < 0 or loss < 0:
        frappe.throw(_("Completed Quantity and Process Loss cannot be negative."))
    if qty + loss <= 0:
        frappe.throw(_("Enter a Completed Quantity or a Process Loss."))
    if qty + loss > remaining + 1e-9:
        frappe.throw(
            _("Completed Quantity plus Process Loss cannot exceed the pending {0}.").format(f"{remaining:g}")
        )
    if end_time < get_datetime(log.from_time):
        frappe.throw(_("End Time cannot be before Start Time."))

    full = qty + loss >= remaining - 1e-9
    if loss and not full:
        frappe.throw(
            _("Enter Process Loss only when closing the job: Completed Quantity plus Process Loss "
              "must equal the pending {0}.").format(f"{remaining:g}")
        )

    log.to_time = end_time
    log.completed_qty = qty
    jc.job_started = 0
    jc.actual_end_date = end_time if full else None
    jc.process_loss_qty = loss

    if full:
        jc.submit()  # Completed, and updates the Work Order operation
    else:
        jc.flags.bf_keep_zero_loss = True
        jc.save()  # stays open for the remaining qty

    frappe.db.commit()
    _sync_for_job_card(jc.name)

    return {
        "status": jc.status,
        "total_completed_qty": jc.total_completed_qty,
        "process_loss_qty": jc.process_loss_qty,
    }