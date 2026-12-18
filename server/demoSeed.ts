import { db, nowUtcIso, withTransaction } from './db.ts';
import { hashPassword } from './security.ts';
import { recordAudit } from './audit.ts';

export function loadDemoPortfolio(
  organizationId: number,
  adminUserId: number,
  demoEmployeePassword: string
): { clientsCreated: number; executivesCreated: number; casesCreated: number } {
  return withTransaction(() => {
    const now = nowUtcIso();
    const passHash = hashPassword(demoEmployeePassword);

    db.prepare('UPDATE organizations SET is_demo = 1, updated_at = ? WHERE id = ?').run(
      now,
      organizationId
    );

    const demoClients = [
      { name: 'IDFC FIRST Bank', code: 'IDFC_FIRST', email: 'collections@idfcfirst-demo.local' },
      { name: 'Kotak Mahindra Bank', code: 'KOTAK_BANK', email: 'recovery@kotak-demo.local' },
      { name: 'Bajaj Finance', code: 'BAJAJ_FIN', email: 'ops@bajajfin-demo.local' },
    ];

    let clientsCreated = 0;
    const clientMap = new Map<string, number>();

    for (const c of demoClients) {
      const existing = db
        .prepare('SELECT id FROM clients WHERE organization_id = ? AND code = ?')
        .get(organizationId, c.code) as { id: number } | undefined;
      if (existing) {
        clientMap.set(c.code, existing.id);
      } else {
        const res = db
          .prepare(
            `INSERT INTO clients (organization_id, name, code, contact_email, is_active, created_at, updated_at)
             VALUES (?, ?, ?, ?, 1, ?, ?)`
          )
          .run(organizationId, c.name, c.code, c.email, now, now);
        clientMap.set(c.code, Number(res.lastInsertRowid));
        clientsCreated += 1;
      }
    }

    const demoExecutives = [
      {
        name: 'Rahul Sharma',
        email: 'rahul.sharma@mahavtaar-demo.local',
        city: 'Indore',
        mobile: '9826011001',
        cities: ['Indore', 'Bhopal', 'Ujjain'],
        buckets: ['B1', 'B2', 'B3'],
        maxCases: 120,
        weight: 1.2,
      },
      {
        name: 'Amit Verma',
        email: 'amit.verma@mahavtaar-demo.local',
        city: 'Bhopal',
        mobile: '9826011002',
        cities: ['Bhopal', 'Indore', 'Jabalpur'],
        buckets: ['B1', 'B2', 'B3', 'B4'],
        maxCases: 100,
        weight: 1.0,
      },
      {
        name: 'Priya Nair',
        email: 'priya.nair@mahavtaar-demo.local',
        city: 'Pune',
        mobile: '9826011003',
        cities: ['Pune', 'Mumbai', 'Nashik'],
        buckets: ['B1', 'B2', 'B3', 'B5'],
        maxCases: 140,
        weight: 1.5,
      },
      {
        name: 'Vikram Patel',
        email: 'vikram.patel@mahavtaar-demo.local',
        city: 'Ahmedabad',
        mobile: '9826011004',
        cities: ['Ahmedabad', 'Surat', 'Indore'],
        buckets: ['B2', 'B3', 'B4', 'B5'],
        maxCases: 90,
        weight: 0.8,
      },
      {
        name: 'Neha Kulkarni',
        email: 'neha.kulkarni@mahavtaar-demo.local',
        city: 'Mumbai',
        mobile: '9826011005',
        cities: ['Mumbai', 'Pune', 'Indore'],
        buckets: ['B1', 'B2', 'B4', 'B5'],
        maxCases: 110,
        weight: 1.0,
      },
    ];

    let executivesCreated = 0;
    const execIds: number[] = [];

    for (const ex of demoExecutives) {
      const existing = db
        .prepare('SELECT id FROM users WHERE email = ?')
        .get(ex.email) as { id: number } | undefined;
      let userId: number;
      if (existing) {
        userId = existing.id;
      } else {
        const res = db
          .prepare(
            `INSERT INTO users (organization_id, name, email, password_hash, role_code, mobile_number, city, is_active, created_at, updated_at)
             VALUES (?, ?, ?, ?, 'EMPLOYEE', ?, ?, 1, ?, ?)`
          )
          .run(organizationId, ex.name, ex.email, passHash, ex.mobile, ex.city, now, now);
        userId = Number(res.lastInsertRowid);
        executivesCreated += 1;

        db.prepare(
          `INSERT OR IGNORE INTO executive_capacity_settings (
            organization_id, user_id, max_active_cases, max_active_pos_paise, default_weight,
            eligible_cities_json, eligible_buckets_json, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          organizationId,
          userId,
          ex.maxCases,
          2500000000,
          ex.weight,
          JSON.stringify(ex.cities),
          JSON.stringify(ex.buckets),
          now
        );
      }

      execIds.push(userId);
      for (const clientId of clientMap.values()) {
        db.prepare(
          `INSERT OR IGNORE INTO user_client_permissions (organization_id, user_id, client_id, can_view, can_manage, created_at)
           VALUES (?, ?, ?, 1, 0, ?)`
        ).run(organizationId, userId, clientId, now);
      }
    }

    const cities = ['Indore', 'Bhopal', 'Pune', 'Mumbai', 'Ahmedabad', 'Ujjain'];
    const buckets = ['B1', 'B2', 'B3', 'B4', 'B5'];
    const names = [
      'Rajesh Malhotra', 'Sunita Deshmukh', 'Karan Singhania', 'Meena Joshi',
      'Deepak Choudhary', 'Anjali Tiwari', 'Suresh Agarwal', 'Kavita Menon',
      'Manoj Kulkarni', 'Pooja Saxena', 'Ramesh Yadav', 'Nitin Gokhale',
      'Swati Bansal', 'Arvind Chauhan', 'Farhan Shaikh', 'Gaurav Mishra',
      'Rekha Nair', 'Harish Solanki', 'Prakash Rathore', 'Seema Chawla',
      'Vivek Dubey', 'Komal Jain', 'Ashok Parmar', 'Nandini Iyer',
    ];

    let casesCreated = 0;
    const idfcId = clientMap.get('IDFC_FIRST')!;
    const kotakId = clientMap.get('KOTAK_BANK')!;
    const bajajId = clientMap.get('BAJAJ_FIN')!;
    const clientRotation = [idfcId, idfcId, kotakId, bajajId];

    for (let i = 0; i < 48; i++) {
      const clientId = clientRotation[i % clientRotation.length];
      const agreementId = `AGR${187329800 + i}`;
      const existingCase = db
        .prepare('SELECT id FROM cases WHERE organization_id = ? AND client_id = ? AND agreement_id = ?')
        .get(organizationId, clientId, agreementId);
      if (existingCase) continue;

      const customerName = `${names[i % names.length]}${i >= names.length ? ` (${i - names.length + 2})` : ''}`;
      const city = cities[i % cities.length];
      const bucket = buckets[i % buckets.length];
      const emiPaise = (4500 + (i % 9) * 1850) * 100;
      const posPaise = (42000 + (i % 15) * 28500) * 100;
      const foreclosurePaise = Math.round(posPaise * 1.045);
      const caseAgeDays = 18 + (i % 140);
      const isAssigned = i < 20;
      const isReady = i >= 20 && i < 26;
      const ownerId = isAssigned ? execIds[i % execIds.length] : null;
      const status = isAssigned ? 'Active' : isReady ? 'Ready to Assign' : 'Unassigned';

      const pastDate = new Date(Date.now() - (15 - (i % 12)) * 86400_000).toISOString();

      const res = db
        .prepare(
          `INSERT INTO cases (
            organization_id, client_id, agreement_id, customer_name, mobile_number,
            city, bucket, emi_amount_paise, principal_outstanding_paise,
            approximate_foreclosure_amount_paise, current_owner_id, case_status,
            settlement_status, is_locked, case_age_days, version, last_feedback,
            last_contact_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'UNPAID', 0, ?, 1, ?, ?, ?, ?)`
        )
        .run(
          organizationId,
          clientId,
          agreementId,
          customerName,
          `98${String(70000000 + i * 1379).slice(0, 8)}`,
          city,
          bucket,
          emiPaise,
          posPaise,
          foreclosurePaise,
          ownerId,
          status,
          caseAgeDays,
          isAssigned ? 'Customer requested callback on salary credit date' : null,
          isAssigned ? pastDate : null,
          pastDate,
          now
        );

      const caseId = Number(res.lastInsertRowid);
      casesCreated += 1;

      db.prepare(
        `INSERT INTO case_status_history (organization_id, client_id, case_id, old_status, new_status, changed_by, reason, created_at)
         VALUES (?, ?, ?, NULL, ?, ?, 'Demo portfolio initialization', ?)`
      ).run(organizationId, clientId, caseId, status, adminUserId, pastDate);

      if (isAssigned && ownerId) {
        db.prepare(
          `INSERT INTO case_ownership_history (
            organization_id, client_id, case_id, owner_id, assigned_at, released_at,
            assignment_type, assigned_by, created_at
          ) VALUES (?, ?, ?, ?, ?, NULL, 'DEMO_SEED', ?, ?)`
        ).run(organizationId, clientId, caseId, ownerId, pastDate, adminUserId, pastDate);

        db.prepare(
          `INSERT INTO case_feedback (
            organization_id, client_id, case_id, user_id, feedback_type, contact_status, remarks, created_at
          ) VALUES (?, ?, ?, ?, 'Call Follow-Up', 'Contacted', 'Customer requested callback on salary credit date', ?)`
        ).run(organizationId, clientId, caseId, ownerId, pastDate);
      } else if (isReady) {
        // Record prior ownership + approved release so Ready-to-Assign Pool shows previous exec & release reason
        const prevOwnerId = execIds[i % execIds.length];
        const prevStart = new Date(Date.now() - 28 * 86400_000).toISOString();
        const relAt = new Date(Date.now() - (i - 18) * 86400_000).toISOString();
        db.prepare(
          `INSERT INTO case_ownership_history (
            organization_id, client_id, case_id, owner_id, assigned_at, released_at,
            assignment_type, assigned_by, release_reference, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, 'DEMO_SEED', ?, 'DEMO_RELEASE', ?)`
        ).run(organizationId, clientId, caseId, prevOwnerId, prevStart, relAt, adminUserId, prevStart);

        const rrRes = db
          .prepare(
            `INSERT INTO case_release_requests (
              organization_id, client_id, case_id, employee_id, release_reason, remarks, last_feedback,
              status, submitted_at, reviewed_by, reviewed_at, review_remarks
            ) VALUES (?, ?, ?, ?, 'Customer not contactable', 'Multiple field and call attempts unreached', 'Switched off on 4 attempts', 'APPROVED', ?, ?, ?, 'Approved for shuffle pool')`
          )
          .run(organizationId, clientId, caseId, prevOwnerId, relAt, adminUserId, relAt);

        db.prepare(
          `INSERT INTO case_release_history (
            organization_id, client_id, case_id, release_request_id, previous_owner_id, release_reason, approved_by, released_at
          ) VALUES (?, ?, ?, ?, ?, 'Customer not contactable', ?, ?)`
        ).run(organizationId, clientId, caseId, Number(rrRes.lastInsertRowid), prevOwnerId, adminUserId, relAt);
      }
    }

    // Seed Phase 4-6 transactions on existing demo cases if payments table is currently empty for this org
    const existingPayCnt = (
      db
        .prepare('SELECT COUNT(*) AS cnt FROM payment_transactions WHERE organization_id = ?')
        .get(organizationId) as { cnt: number }
    ).cnt;

    if (existingPayCnt === 0) {
      const assignedCases = db
        .prepare(
          `SELECT c.*, (SELECT oh.id FROM case_ownership_history oh WHERE oh.case_id = c.id AND oh.released_at IS NULL ORDER BY oh.id DESC LIMIT 1) AS oh_id,
                  (SELECT oh.assigned_at FROM case_ownership_history oh WHERE oh.case_id = c.id AND oh.released_at IS NULL ORDER BY oh.id DESC LIMIT 1) AS assigned_at
           FROM cases c
           WHERE c.organization_id = ? AND c.current_owner_id IS NOT NULL
           ORDER BY c.id ASC LIMIT 10`
        )
        .all(organizationId) as Array<Record<string, unknown>>;

      const insertPay = db.prepare(
        `INSERT OR IGNORE INTO payment_transactions (
          organization_id, client_id, case_id, agreement_id, source_reference,
          amount_paise, payment_type, actual_payment_at, decision, decision_maker_id, decision_at,
          attributed_owner_id, ownership_history_id, attribution_status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ATTRIBUTED', ?)`
      );

      assignedCases.forEach((c, idx) => {
        const payTime = new Date(new Date(String(c.assigned_at || now)).getTime() + 3600_000 * 24).toISOString();
        if (idx < 4) {
          // Paid DAC partial payments
          const amt = Math.round(Number(c.emi_amount_paise) * 1.5);
          insertPay.run(
            organizationId,
            Number(c.client_id),
            Number(c.id),
            String(c.agreement_id),
            `DEMO-DAC-${1000 + idx}`,
            amt,
            'DAC',
            payTime,
            'PAID',
            adminUserId,
            now,
            Number(c.current_owner_id),
            c.oh_id ? Number(c.oh_id) : null,
            now
          );
          db.prepare("UPDATE cases SET settlement_status = 'PARTIALLY_PAID', updated_at = ? WHERE id = ?").run(
            now,
            Number(c.id)
          );
        } else if (idx === 4) {
          // Paid ECS transaction (excluded from DAC!)
          insertPay.run(
            organizationId,
            Number(c.client_id),
            Number(c.id),
            String(c.agreement_id),
            `DEMO-ECS-${1000 + idx}`,
            Number(c.emi_amount_paise),
            'ECS',
            payTime,
            'PAID',
            adminUserId,
            now,
            Number(c.current_owner_id),
            c.oh_id ? Number(c.oh_id) : null,
            now
          );
          db.prepare("UPDATE cases SET settlement_status = 'PARTIALLY_PAID', updated_at = ? WHERE id = ?").run(
            now,
            Number(c.id)
          );
        } else if (idx === 5) {
          // Paid SPECIAL + full settlement candidate ('PENDING_SETTLEMENT_REVIEW')
          insertPay.run(
            organizationId,
            Number(c.client_id),
            Number(c.id),
            String(c.agreement_id),
            `DEMO-SPL-${1000 + idx}`,
            Number(c.principal_outstanding_paise),
            'SPECIAL',
            payTime,
            'PAID',
            adminUserId,
            now,
            Number(c.current_owner_id),
            c.oh_id ? Number(c.oh_id) : null,
            now
          );
          db.prepare(
            "UPDATE cases SET settlement_status = 'PENDING_SETTLEMENT_REVIEW', updated_at = ? WHERE id = ?"
          ).run(now, Number(c.id));
        } else if (idx === 6) {
          // Pending review payment awaiting Management Paid/Unpaid decision
          insertPay.run(
            organizationId,
            Number(c.client_id),
            Number(c.id),
            String(c.agreement_id),
            `DEMO-PND-${1000 + idx}`,
            Number(c.emi_amount_paise),
            'DAC',
            payTime,
            'PENDING_REVIEW',
            null,
            null,
            Number(c.current_owner_id),
            c.oh_id ? Number(c.oh_id) : null,
            now
          );
        } else if (idx === 7) {
          // Settled case + Rollback workflow demonstration (preserving original DAC credit)
          insertPay.run(
            organizationId,
            Number(c.client_id),
            Number(c.id),
            String(c.agreement_id),
            `DEMO-DAC-SET-${1000 + idx}`,
            Number(c.principal_outstanding_paise),
            'DAC',
            payTime,
            'PAID',
            adminUserId,
            now,
            Number(c.current_owner_id),
            c.oh_id ? Number(c.oh_id) : null,
            now
          );
          db.prepare(
            "UPDATE cases SET case_status = 'Rollback Assigned', settlement_status = 'FULLY_SETTLED', is_locked = 1, updated_at = ? WHERE id = ?"
          ).run(now, Number(c.id));
          db.prepare(
            `INSERT INTO case_settlements (organization_id, client_id, case_id, confirmed_by, confirmed_at, remarks)
             VALUES (?, ?, ?, ?, ?, 'Demo verified full settlement')`
          ).run(organizationId, Number(c.client_id), Number(c.id), adminUserId, now);

          const rbExecId = execIds.find((eid) => eid !== Number(c.current_owner_id)) || execIds[0];
          const rbRes = db
            .prepare(
              `INSERT INTO rollback_cases (
                organization_id, client_id, case_id, original_owner_id, rollback_owner_id,
                rollback_status, remarks, assigned_at, created_at
              ) VALUES (?, ?, ?, ?, ?, 'ASSIGNED', 'Post-settlement NOC verification audit', ?, ?)`
            )
            .run(
              organizationId,
              Number(c.client_id),
              Number(c.id),
              Number(c.current_owner_id),
              rbExecId,
              now,
              now
            );
          db.prepare(
            `INSERT INTO rollback_history (rollback_case_id, action, actor_id, remarks, created_at)
             VALUES (?, 'ROLLBACK_ASSIGNED', ?, 'Post-settlement NOC verification audit', ?)`
          ).run(Number(rbRes.lastInsertRowid), adminUserId, now);
        } else if (idx === 8) {
          // Pending Release Request from assigned executive
          db.prepare(
            `INSERT INTO case_release_requests (
              organization_id, client_id, case_id, employee_id, release_reason, remarks, last_feedback, status, submitted_at
            ) VALUES (?, ?, ?, ?, 'Customer shifted', 'Verified tenant vacated address during field visit', 'Neighbors confirmed customer relocated', 'PENDING', ?)`
          ).run(organizationId, Number(c.client_id), Number(c.id), Number(c.current_owner_id), now);
          db.prepare("UPDATE cases SET case_status = 'Release Requested', updated_at = ? WHERE id = ?").run(
            now,
            Number(c.id)
          );
        } else if (idx === 9) {
          // Pending Transfer Request awaiting recipient acceptance
          const recId = execIds.find((eid) => eid !== Number(c.current_owner_id)) || execIds[0];
          const trRes = db
            .prepare(
              `INSERT INTO case_transfer_requests (
                organization_id, client_id, batch_ref, requesting_employee_id, receiving_employee_id,
                status, reason, requested_at
              ) VALUES (?, ?, 'TRF-DEMO01', ?, ?, 'PENDING_ACCEPTANCE', 'Customer address falls in recipient field zone', ?)`
            )
            .run(organizationId, Number(c.client_id), Number(c.current_owner_id), recId, now);
          db.prepare('INSERT INTO case_transfer_request_items (transfer_request_id, case_id) VALUES (?, ?)').run(
            Number(trRes.lastInsertRowid),
            Number(c.id)
          );
        }
      });
    }

    recordAudit({
      organizationId,
      userId: adminUserId,
      userRole: 'MANAGEMENT',
      action: 'DEMO_DATA_LOADED',
      entityType: 'organization',
      entityId: organizationId,
      after: { clientsCreated, executivesCreated, casesCreated },
    });

    return { clientsCreated, executivesCreated, casesCreated };
  });
}
