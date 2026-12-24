import type { FastifyInstance } from 'fastify';

import { authenticateRequest, hasSessionPermission, type BffDeps } from '../auth/guards.js';
import type { StoredMobileSession } from '../auth/session-store.js';
import { apiOk } from '../lib/errors.js';
import { orgPath } from './read.routes.js';

/*
 * Aggregate behind the HR director dashboard. Mirrors the web BFF
 * (hrm-frontend/src/app/api/hrm/dashboard/route.ts) for the blocks the web page displays.
 * Left out on purpose: the hard-coded absenteeism delta and the "departures x 3" yearly figure,
 * the medical and declaration deadlines (the web page hides both).
 */

type Employee = {
  id: string;
  matricule?: string | null;
  actorDisplayName?: string | null;
  status?: string;
  dateEmbauche?: string | null;
  departmentCode?: string | null;
};
type Contract = { id: string; type?: string; status?: string; dateFin?: string | null; salaireBase?: number | string | null };
type Leave = { id: string; employeeId: string; type: string; status?: string; dateDebut: string; dateFin: string; nbJours?: number | string };
type Expense = { id: string; employeeId: string; totalMontant?: number | string; motif?: string | null; periode: string };
type Training = { id: string; intitule: string; status: string; organisme?: string | null; nbPlaces?: number | null; dateDebut?: string | null; dateFin?: string | null };
type Review = { id: string; employeeId: string; periode: string; status: string; noteGlobale?: number | string | null };
type Declaration = { id: string; type: string; periode: string; statut: string };
type JobOffer = { id: string; poste: string; status: string; dateLimite?: string | null };
type Application = { id: string; status: string };

type Urgency = 'today' | 'thisWeek' | 'later';
type Todo = {
  key: string;
  kind: 'leave' | 'expense' | 'review' | 'contract';
  id: string;
  employeeName: string;
  description: string;
  urgency: Urgency;
};

const LEAVE_LABELS: Record<string, string> = {
  ANNUAL: 'Congé annuel',
  SICK: 'Arrêt maladie',
  MATERNITY: 'Maternité',
  PATERNITY: 'Paternité',
  UNPAID: 'Sans solde',
  SPECIAL: 'Congé spécial',
};

const DAY_MS = 86_400_000;

function urgencyOf(date: string): Urgency {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const days = (new Date(date).getTime() - today.getTime()) / DAY_MS;
  if (days <= 0) return 'today';
  return days <= 7 ? 'thisWeek' : 'later';
}

const quarterOf = (date: Date) => `${date.getFullYear()}-Q${Math.floor(date.getMonth() / 3) + 1}`;

const percent = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0);

async function buildDashboard(deps: BffDeps, session: StoredMobileSession) {
  const now = new Date();
  const orgId = session.workspace?.organizationId;
  const agencyId = session.workspace?.agencyId;
  const agency: Record<string, string> = agencyId ? { agencyId } : {};

  // Same degradation as the web: a source that fails or is not permitted counts as empty.
  const list = async <T>(permission: string, path: string): Promise<T[]> => {
    if (!orgId || !hasSessionPermission(session, permission)) return [];
    return (await deps.ksm.call<T[]>(path, {}, session).catch(() => [])) ?? [];
  };

  const [employees, pendingLeaves, expenses, trainings, reviews, declarations, offers] = await Promise.all([
    list<Employee>('hrm:employee:read', orgPath('/api/v1/hrm/employees', session, agency)),
    list<Leave>('hrm:leave:approve', orgPath('/api/v1/hrm/leaves/pending', session, agency)),
    list<Expense>('hrm:expense:read', orgPath('/api/v1/hrm/expenses', session, { status: 'SUBMITTED' })),
    list<Training>('hrm:training:read', orgPath('/api/v1/hrm/trainings', session)),
    list<Review>('hrm:review:read', orgPath('/api/v1/hrm/reviews', session, { periode: quarterOf(now) })),
    list<Declaration>('hrm:declaration:read', orgPath('/api/v1/hrm/declarations', session, {}, 'orgId')),
    list<JobOffer>('hrm:recruitment:read', orgPath('/api/v1/hrm/job-offers', session)),
  ]);

  const activeEmployees = employees.filter((e) => e.status === 'ACTIVE');
  const contractScan = await Promise.all(
    activeEmployees.slice(0, 80).map(async (employee) => ({
      employee,
      contracts: await list<Contract>(
        'hrm:employee:read',
        `/api/v1/hrm/employees/${encodeURIComponent(employee.id)}/contracts`,
      ),
    })),
  );
  const offerScan = await Promise.all(
    offers.slice(0, 30).map(async (offer) => ({
      offer,
      applications: await list<Application>(
        'hrm:recruitment:read',
        `/api/v1/hrm/job-offers/${encodeURIComponent(offer.id)}/applications`,
      ),
    })),
  );

  const names = new Map(employees.map((e) => [e.id, e.actorDisplayName ?? e.matricule ?? e.id.slice(0, 8)]));
  const nameOf = (id: string) => names.get(id) ?? id.slice(0, 8);

  const in30Days = new Date(now.getTime() + 30 * DAY_MS);
  const expiring = contractScan.flatMap(({ employee, contracts }) => {
    const contract = contracts.find((c) => c.status === 'ACTIVE' && c.type === 'CDD');
    if (!contract?.dateFin) return [];
    const end = new Date(contract.dateFin);
    return end > now && end <= in30Days ? [{ employee, contract }] : [];
  });
  const salaryMass = contractScan.reduce(
    (sum, { contracts }) => sum + Number(contracts.find((c) => c.status === 'ACTIVE')?.salaireBase ?? 0),
    0,
  );

  const series = Array.from({ length: 12 }, (_, i) => {
    const start = new Date(now.getFullYear(), now.getMonth() - (11 - i), 1);
    const end = new Date(start.getFullYear(), start.getMonth() + 1, 0);
    return {
      label: start.toLocaleDateString('fr-FR', { month: 'short' }).replace('.', ''),
      value: activeEmployees.filter((e) => e.dateEmbauche && new Date(e.dateEmbauche) <= end).length,
    };
  });
  const first = series[0]?.value ?? 0;
  const delta = (series.at(-1)?.value ?? 0) - first;

  const departures = employees.filter((e) => e.status === 'TERMINATED').length;
  const hiredSince = (since: Date) =>
    employees.filter((e) => e.dateEmbauche && new Date(e.dateEmbauche) >= since).length;

  const departments = new Map<string, number>();
  for (const e of activeEmployees) {
    const code = (e.departmentCode ?? '—').trim() || '—';
    departments.set(code, (departments.get(code) ?? 0) + 1);
  }

  const minus30Days = new Date(now.getTime() - 30 * DAY_MS);
  const recentLeaveDays = pendingLeaves
    .filter((l) => l.status === 'APPROVED' && new Date(l.dateDebut) >= minus30Days)
    .reduce((sum, l) => sum + Number(l.nbJours ?? 0), 0);

  const scores = reviews.filter((r) => r.noteGlobale != null).map((r) => Number(r.noteGlobale));
  const averageScore = scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : 0;

  const openReviews = reviews.filter((r) => r.status === 'SUBMITTED' || r.status === 'ACKNOWLEDGED');
  const todo: Todo[] = [
    ...pendingLeaves.slice(0, 4).map((l): Todo => ({
      key: `leave:${l.id}`,
      kind: 'leave',
      id: l.id,
      employeeName: nameOf(l.employeeId),
      description: `${Number(l.nbJours).toFixed(0)} jours · ${LEAVE_LABELS[l.type] ?? l.type} · ${l.dateDebut} → ${l.dateFin}`,
      urgency: urgencyOf(l.dateDebut),
    })),
    ...expenses.slice(0, 4).map((r): Todo => ({
      key: `expense:${r.id}`,
      kind: 'expense',
      id: r.id,
      employeeName: nameOf(r.employeeId),
      description: `${Number(r.totalMontant ?? 0).toLocaleString('fr-FR')} XAF · ${r.motif ?? r.periode}`,
      urgency: 'today',
    })),
    ...openReviews.slice(0, 3).map((r): Todo => ({
      key: `review:${r.id}`,
      kind: 'review',
      id: r.id,
      employeeName: nameOf(r.employeeId),
      description: `Évaluation ${r.periode} · ${r.status === 'ACKNOWLEDGED' ? 'à finaliser' : 'à valider'}`,
      urgency: 'thisWeek',
    })),
    ...expiring.slice(0, 3).map(({ employee, contract }): Todo => ({
      key: `contract:${contract.id}`,
      kind: 'contract',
      id: employee.id,
      employeeName: nameOf(employee.id),
      description: `CDD arrive à terme le ${contract.dateFin}`,
      urgency: 'thisWeek',
    })),
  ].slice(0, 8);

  const published = offerScan.filter((o) => o.offer.status === 'PUBLISHED');
  const upcoming = [
    ...trainings
      .filter((t) => t.status === 'PLANNED' && t.dateDebut && new Date(t.dateDebut) > now)
      .sort((a, b) => +new Date(a.dateDebut!) - +new Date(b.dateDebut!))
      .slice(0, 2)
      .map((t) => ({
        key: `training:${t.id}`,
        kind: 'training' as const,
        id: t.id,
        date: t.dateDebut ?? '',
        title: t.intitule,
        description: `${t.organisme ?? '—'} · ${t.nbPlaces ?? 0} places`,
      })),
    ...published
      .filter((o) => o.applications.length > 0)
      .slice(0, 2)
      .map((o) => ({
        key: `offer:${o.offer.id}`,
        kind: 'offer' as const,
        id: o.offer.id,
        date: o.offer.dateLimite ?? '',
        title: 'Comité de recrutement',
        description: `${o.applications.length} candidatures en lice · ${o.offer.poste}`,
      })),
  ];

  const activity = [
    ...pendingLeaves.slice(0, 3).map((l) => ({
      key: `act-l-${l.id}`,
      when: l.dateDebut,
      actor: nameOf(l.employeeId),
      verb: 'a soumis une demande de congé',
    })),
    ...expenses.slice(0, 2).map((r) => ({
      key: `act-e-${r.id}`,
      when: r.periode,
      actor: nameOf(r.employeeId),
      verb: `a soumis une note de frais (${Number(r.totalMontant ?? 0).toLocaleString('fr-FR')} XAF)`,
    })),
    ...trainings
      .filter((t) => t.status === 'COMPLETED')
      .slice(0, 2)
      .map((t) => ({
        key: `act-t-${t.id}`,
        when: t.dateFin ?? '',
        actor: 'Système Formation',
        verb: `a clôturé la session "${t.intitule}"`,
      })),
    ...declarations
      .filter((d) => d.statut === 'ACKNOWLEDGED')
      .slice(0, 2)
      .map((d) => ({
        key: `act-d-${d.id}`,
        when: d.periode,
        actor: 'Système Paie',
        verb: `a validé la déclaration ${d.type} ${d.periode}`,
      })),
    ...published.slice(0, 1).map((o) => ({
      key: `act-o-${o.offer.id}`,
      when: o.offer.dateLimite ?? '',
      actor: 'Recrutement',
      verb: `a publié l'offre d'emploi ${o.offer.poste}`,
    })),
  ].slice(0, 6);

  const applications = offerScan.flatMap((o) => o.applications);

  return {
    hero: {
      effectif: {
        active: activeEmployees.length,
        entries: hiredSince(new Date(now.getFullYear(), now.getMonth() - 1, 1)),
        departs: departures,
        delta,
      },
      masseSalariale: {
        value: salaryMass,
        month: now.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' }),
      },
      absenteism: { pct: percent(recentLeaveDays, activeEmployees.length * 22) },
      engagement: { score: Math.round(averageScore * 20) },
    },
    evolution: {
      series,
      entries: hiredSince(new Date(now.getFullYear() - 1, now.getMonth(), 1)),
      turnoverPct: percent(departures, employees.length),
      growthPct: percent(delta, first),
    },
    departments: {
      total: activeEmployees.length,
      items: [...departments]
        .map(([code, count]) => ({ code, count }))
        .sort((a, b) => b.count - a.count),
    },
    leaves: { pending: pendingLeaves.length },
    expenses: { pending: expenses.length },
    reviews: { open: todo.filter((t) => t.kind === 'review').length },
    contracts: { expiringSoon: expiring.length },
    recruitment: {
      openOffers: published.length,
      activeApplications: applications.filter((a) => a.status !== 'REJECTED' && a.status !== 'HIRED').length,
      interviewing: applications.filter((a) => a.status === 'INTERVIEWING').length,
      hires: applications.filter((a) => a.status === 'HIRED').length,
    },
    todo: { items: todo, urgent: todo.filter((t) => t.urgency === 'today').length, total: todo.length },
    upcoming,
    activity,
  };
}

export function registerHrDirectorRoutes(app: FastifyInstance, deps: BffDeps) {
  app.get('/api/hrm/dashboard', async (request, reply) => {
    const session = await authenticateRequest(request, reply, deps);
    if (!session) return;
    return apiOk(await buildDashboard(deps, session));
  });
}
