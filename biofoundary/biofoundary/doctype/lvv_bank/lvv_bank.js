// Copyright (c) 2026, Pragati Dike and contributors
// For license information, please see license.txt

frappe.ui.form.on('LVV Bank', {
    refresh: function(frm) {
        update_unique_ids(frm);
        if (frm.doc.employee_function) {
            apply_employee_function_filters(frm);
        }
    },
    employee_function: function(frm) {
            // Clear dependent fields when employee function changes
            frm.set_value('project', '');
            frm.set_value('cost_center', '');
            frm.set_value('segment', '');

            if (frm.doc.employee_function) {
                apply_employee_function_filters(frm);
            } else {
                frm.set_query('project', () => ({}));
                frm.set_query('cost_center', () => ({}));
                frm.set_query('segment', () => ({}));
            }
        },
         onload: function(frm) {
        if (!frm.doc.posting_date) {
            frm.set_value('posting_date', frappe.datetime.get_today());
        }
        if (!frm.doc.posting_time) {
            frm.set_value('posting_time', frappe.datetime.now_time());
        }
    },
    tuml_value: function(frm) {
        calculate_total_tu(frm);
    },

    total_volume_ml: function(frm) {
        calculate_total_tu(frm);
        if ( frm.doc.total_volume_ml <=0) {
                frappe.throw(__('Total Volume Should be greater than 0.'));
            }
    }
});

frappe.ui.form.on('LVV Bank CT', {
    // Trigger when a row is added
    items_add: function(frm, cdt, cdn) {
        update_unique_ids(frm);
    },
    items_remove: function(frm, cdt, cdn) {
        update_unique_ids(frm);
    }
});

function update_unique_ids(frm) {
    if (!frm.doc.name) return;

    (frm.doc.items || []).forEach(function(row, index) {
        let unique_id = frm.doc.name + '-' + (index + 1);
        if (row.unique_id !== unique_id) {
            frappe.model.set_value(row.doctype, row.name, 'unique_id', unique_id);
        }
    });
}

function calculate_total_tu(frm) {
    let tuml = flt(frm.doc.tuml_value) || 0;
    let volume = flt(frm.doc.total_volume_ml) || 0;
    frm.set_value('total_tu', tuml * volume);
}


function apply_employee_function_filters(frm) {
    frappe.db.get_doc('Employee Function', frm.doc.employee_function)
        .then(ef => {

            // --- Project Filter ---
            // project_list child table has field: projects (Link -> Project)
            const projects = (ef.project_list || []).map(r => r.projects).filter(Boolean);
            console.log('Allowed Projects:', projects);

            frm.set_query('project', function() {
                if (!projects.length) return {};
                return {
                    filters: [
                        ['name', 'in', projects]
                    ]
                };
            });

            // --- Cost Center Filter ---
            // cost_center child table has field: cost_center (Link -> Cost Center)
            const cost_centers = (ef.cost_center || []).map(r => r.cost_center).filter(Boolean);
            console.log('Allowed Cost Centers:', cost_centers);

            frm.set_query('cost_center', function() {
                if (!cost_centers.length) return {};
                return {
                    filters: [
                        ['name', 'in', cost_centers]
                    ]
                };
            });

            // --- Segment Filter ---
            // table_xlgh child table has field: segment (Link -> Segment)
            const segments = (ef.table_xlgh || []).map(r => r.segment).filter(Boolean);
            console.log('Allowed Segments:', segments);

            frm.set_query('segment', function() {
                if (!segments.length) return {};
                return {
                    filters: [
                        ['name', 'in', segments]
                    ]
                };
            });

        });
}