// Сквозная проверка «Ведения работ»: доступ участников, этапы и задачи,
// фотоотчёты в приватном хранилище, лента, уведомления, режим «только чтение».
//
// Запуск против ЛОКАЛЬНОГО API (никогда не против боевого: скрипт создаёт
// пользователей, проекты и файлы):
//
//   docker compose up -d mysql minio
//   node_modules/.bin/prisma migrate deploy
//   node_modules/.bin/tsx prisma/seed.ts   # услуги: из них строится шаблон этапов
//   node dist/src/main                     # в другом терминале
//   node scripts/smoke-works.mjs [http://127.0.0.1:8080]
//
// Создаёт тестовые учётки со случайными паролями; пароли никуда не выводит.
// Код выхода 0, если все проверки прошли.
import { randomBytes } from 'node:crypto';
import http from 'node:http';

const BASE = process.argv[2] ?? 'http://127.0.0.1:8080';
const baseUrl = new URL(BASE);
if (baseUrl.hostname !== '127.0.0.1' && baseUrl.hostname !== 'localhost') {
  console.error('Скрипт создаёт тестовые данные и запускается только против локального API (127.0.0.1 или localhost).');
  process.exit(2);
}

const run = randomBytes(4).toString('hex');
let failed = 0;
let passed = 0;

function check(name, ok, detail = '') {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}

async function parse(res) {
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* не JSON */ }
  return { status: res.status, json, text };
}

async function api(method, path, { token, body } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return parse(res);
}

/** multipart-запрос: сначала текстовые поля, затем файлы (так шлёт веб). */
async function upload(path, { token, fields = {}, files = [] } = {}) {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  for (const f of files) {
    form.append(f.field ?? 'files', new Blob([f.data], { type: f.type ?? 'application/octet-stream' }), f.name);
  }
  const res = await fetch(BASE + path, {
    method: 'POST',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });
  return parse(res);
}

/**
 * GET с путём «как есть». fetch нормализует `/a/../b` и `/./b` до отправки,
 * а проверить нужно именно такие адреса.
 */
function rawGet(path) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: baseUrl.hostname, port: baseUrl.port || 80, path, method: 'GET' },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks) }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

async function register(label, extra = {}) {
  const email = `${label}.${run}@test.local`;
  const password = randomBytes(9).toString('base64url');
  const r = await api('POST', '/api/v1/auth/register', {
    body: { email, password, name: `Тест ${label}`, ...extra },
  });
  return { r, email, token: r.json?.accessToken };
}

/** Сдвигает дату `ГГГГ-ММ-ДД` на число дней. */
function shiftDay(ymd, days) {
  const d = new Date(`${ymd}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// Настоящий PNG 1×1 и минимальный JPEG (достаточно заголовка: сервер смотрит первые байты)
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), Buffer.from('JFIF\0'), randomBytes(64)]);

const W = '/api/v1/works';
const ADDRESS = `Алматы, ул. Проверочная, ${run}, кв. 7`;

// ------------------------------------------------------------- подготовка
console.log('\n# Подготовка: заказ, переписка, предложение исполнителю');

const client = await register('works-client', { role: 'CLIENT' });
const otherClient = await register('works-client-b', { role: 'CLIENT' });
const contractor = await register('works-contractor', { role: 'CONTRACTOR' });
const otherContractor = await register('works-contractor-b', { role: 'CONTRACTOR' });
check('учётки созданы', [client, otherClient, contractor, otherContractor].every((u) => !!u.token));

const contractorId = (await api('GET', '/api/v1/contractor-profile/me', { token: contractor.token })).json?.id;
const otherContractorId = (await api('GET', '/api/v1/contractor-profile/me', { token: otherContractor.token })).json?.id;
check('у исполнителей есть профили', !!contractorId && !!otherContractorId);

const serviceList = (await api('GET', '/api/v1/services?take=5')).json?.items ?? [];
const services = serviceList.slice(0, 2);
check('в базе есть услуги для шаблона этапов (иначе выполните сид)', services.length === 2, `найдено ${serviceList.length}`);

const created = await api('POST', '/projects', {
  token: client.token,
  body: {
    title: `Ремонт квартиры ${run}`,
    description: 'Тестовый заказ для проверки ведения работ',
    services: services.map((s) => ({ serviceId: s.id })),
  },
});
const projectId = created.json?.id;
check('клиент создал заказ', created.status === 201 && !!projectId, `HTTP ${created.status}`);

const contact = await api('POST', `/api/v1/conversations/${projectId}/contact`, { token: contractor.token });
check('исполнитель откликнулся', contact.status === 201 || contact.status === 200, `HTTP ${contact.status}`);
// второй исполнитель тоже переписывается с клиентом: позже клиент выберет его
await api('POST', `/api/v1/conversations/${projectId}/contact`, { token: otherContractor.token });

const offer = await api('POST', '/api/v1/assignments', { token: client.token, body: { projectId, contractorId } });
const assignmentId = offer.json?.id;
check('клиент предложил заказ исполнителю', offer.status === 201 && !!assignmentId, `HTTP ${offer.status}`);

// ------------------------------------------------------- создание ведения
console.log('\n# Создание ведения');
{
  const early = await api('POST', W, { token: client.token, body: { assignmentId, address: ADDRESS } });
  check('пока исполнитель не принял предложение, ведение создать нельзя → 409', early.status === 409, `HTTP ${early.status}`);

  const accepted = await api('POST', `/api/v1/assignments/${assignmentId}/accept`, { token: contractor.token });
  check('исполнитель принял предложение', accepted.status === 200 && accepted.json?.status === 'ACCEPTED', `HTTP ${accepted.status}`);
  check('у принятого назначения ещё нет ведения', accepted.json?.work === null);

  const body = { assignmentId, address: ADDRESS };
  const guest = await api('POST', W, { body });
  check('без входа создать нельзя → 401', guest.status === 401, `HTTP ${guest.status}`);
  const byOtherClient = await api('POST', W, { token: otherClient.token, body });
  check('другой клиент создать не может → 403', byOtherClient.status === 403, `HTTP ${byOtherClient.status}`);
  const byOtherContractor = await api('POST', W, { token: otherContractor.token, body });
  check('другой исполнитель создать не может → 403', byOtherContractor.status === 403, `HTTP ${byOtherContractor.status}`);

  const noAddress = await api('POST', W, { token: client.token, body: { assignmentId } });
  check('без адреса → 400', noAddress.status === 400, `HTTP ${noAddress.status}`);
  const badDate = await api('POST', W, { token: client.token, body: { ...body, plannedStartAt: '05.12.2026' } });
  check('дата не в формате ГГГГ-ММ-ДД → 400', badDate.status === 400, `HTTP ${badDate.status}`);
  const noSuchDay = await api('POST', W, { token: client.token, body: { ...body, plannedEndAt: '2027-02-30' } });
  check('несуществующая дата → 400', noSuchDay.status === 400, `HTTP ${noSuchDay.status}`);
  const reversed = await api('POST', W, { token: client.token, body: { ...body, plannedStartAt: '2027-03-01', plannedEndAt: '2027-02-01' } });
  check('начало позже окончания → 400', reversed.status === 400, `HTTP ${reversed.status}`);
  const badAmount = await api('POST', W, { token: client.token, body: { ...body, agreedAmount: '3500000' } });
  check('сумма строкой → 400', badAmount.status === 400, `HTTP ${badAmount.status}`);
  const fraction = await api('POST', W, { token: client.token, body: { ...body, agreedAmount: 1000.5 } });
  check('дробная сумма → 400', fraction.status === 400, `HTTP ${fraction.status}`);
  const unknown = await api('POST', W, { token: client.token, body: { ...body, assignmentId: 'no-such-assignment' } });
  check('неизвестное назначение → 404', unknown.status === 404, `HTTP ${unknown.status}`);
}

const createdWork = await api('POST', W, {
  token: client.token,
  body: { assignmentId, address: `  ${ADDRESS}  `, plannedStartAt: '2026-12-05', plannedEndAt: '2027-02-28', agreedAmount: 3500000 },
});
const workId = createdWork.json?.id;
const work0 = createdWork.json ?? {};
check('клиент создал ведение', createdWork.status === 201 && !!workId, `HTTP ${createdWork.status}`);
check('адрес сохранён без лишних пробелов', work0.address === ADDRESS);
check('даты читаются теми же, что записаны', work0.plannedStartAt === '2026-12-05' && work0.plannedEndAt === '2027-02-28',
  `${work0.plannedStartAt} … ${work0.plannedEndAt}`);
check('сумма сохранена в целых тенге', work0.agreedAmount === 3500000);
check('ведение идёт, клиент может менять', work0.state === 'ACTIVE' && work0.canWrite === true && work0.viewerRole === 'client');
check('в ответе есть заказ, назначение и участники',
  work0.project?.id === projectId && work0.assignment?.id === assignmentId &&
  !!work0.client?.id && work0.contractor?.id === contractorId && !!work0.contractor?.user?.id);
check('этапы созданы из услуг заказа, в том же порядке',
  work0.stages?.length === services.length && work0.stages.every((s, i) => s.title === services[i].name && s.status === 'PLANNED'),
  (work0.stages ?? []).map((s) => s.title).join(' | '));
check('прогресс нулевой', work0.progress?.stagesTotal === services.length && work0.progress?.stagesDone === 0 && work0.progress?.percent === 0);
const today = work0.today;
check('сервер сообщает сегодняшний день', /^\d{4}-\d{2}-\d{2}$/.test(today ?? ''), today);

{
  const again = await api('POST', W, { token: client.token, body: { assignmentId, address: ADDRESS } });
  check('второе ведение по тому же назначению → 409', again.status === 409, `HTTP ${again.status}`);
  const againByContractor = await api('POST', W, { token: contractor.token, body: { assignmentId, address: ADDRESS } });
  check('и от исполнителя тоже → 409', againByContractor.status === 409, `HTTP ${againByContractor.status}`);

  const list = await api('GET', `/api/v1/assignments?projectId=${projectId}`, { token: client.token });
  check('назначение знает о своём ведении', list.json?.find((a) => a.id === assignmentId)?.work?.id === workId);

  const notifs = await api('GET', '/notification', { token: contractor.token });
  const n = (notifs.json ?? []).find((x) => x.data?.kind === 'WORK_CREATED' && x.data?.workId === workId);
  check('исполнитель получил уведомление о ведении', !!n && n.data?.projectId === projectId);
  check('в уведомлении нет conversationId (иначе веб откроет чат)', !!n && !('conversationId' in n.data));

  const pub = await api('GET', `/projects/${projectId}`);
  check('в публичной карточке заказа нет адреса объекта и суммы',
    pub.status === 200 && !pub.text.includes(run + ', кв. 7') && !pub.text.includes('3500000') && !('works' in (pub.json ?? {})));
}

// ----------------------------------------------------------- этапы и задачи
console.log('\n# Этапы и задачи');
let work = work0;
const stageByTitle = (title) => work.stages.find((s) => s.title === title);
{
  const past = shiftDay(today, -3);
  const added = await api('POST', `${W}/${workId}/stages`, {
    token: contractor.token,
    body: { title: '  Демонтаж  ', plannedStartAt: shiftDay(today, -10), plannedEndAt: past },
  });
  work = added.json ?? work;
  const demo = stageByTitle('Демонтаж');
  check('исполнитель добавил этап, он встал в конец', added.status === 201 && !!demo && work.stages.at(-1).id === demo.id, `HTTP ${added.status}`);
  check('плановая дата этапа читается той же', demo?.plannedEndAt === past, demo?.plannedEndAt);
  check('этап с прошедшим сроком просрочен на 3 дня', demo?.isOverdue === true && demo?.overdueDays === 3, `overdueDays=${demo?.overdueDays}`);
  check('ведение показывает просрочку', work.isOverdue === true && work.overdueStagesCount === 1);

  const reversed = await api('POST', `${W}/${workId}/stages`, {
    token: contractor.token, body: { title: 'Отделка', plannedStartAt: '2027-02-10', plannedEndAt: '2027-02-01' },
  });
  check('этап с началом позже окончания → 400', reversed.status === 400, `HTTP ${reversed.status}`);
  const noTitle = await api('POST', `${W}/${workId}/stages`, { token: contractor.token, body: { title: '   ' } });
  check('этап без названия → 400', noTitle.status === 400, `HTTP ${noTitle.status}`);

  const patched = await api('PATCH', `${W}/${workId}/stages/${demo.id}`, {
    token: client.token, body: { title: 'Демонтаж перегородок', plannedEndAt: shiftDay(today, 5) },
  });
  work = patched.json ?? work;
  const renamed = work.stages.find((s) => s.id === demo.id);
  check('клиент изменил название и срок этапа', patched.status === 200 && renamed?.title === 'Демонтаж перегородок' && renamed?.plannedEndAt === shiftDay(today, 5));
  check('после переноса срока просрочки нет', renamed?.isOverdue === false && work.isOverdue === false && work.overdueStagesCount === 0);

  const cleared = await api('PATCH', `${W}/${workId}/stages/${demo.id}`, { token: client.token, body: { plannedStartAt: null, plannedEndAt: null } });
  const noDates = cleared.json?.stages?.find((s) => s.id === demo.id);
  check('null очищает плановые даты этапа', cleared.status === 200 && noDates?.plannedStartAt === null && noDates?.plannedEndAt === null);

  const foreign = await api('PATCH', `${W}/${workId}/stages/no-such-stage`, { token: client.token, body: { title: 'X' } });
  check('этап, которого нет в этом ведении → 404', foreign.status === 404, `HTTP ${foreign.status}`);

  // статусы
  const badStatus = await api('POST', `${W}/${workId}/stages/${demo.id}/status`, { token: contractor.token, body: { status: 'CANCELLED' } });
  check('неизвестный статус этапа → 400', badStatus.status === 400, `HTTP ${badStatus.status}`);

  const started = await api('POST', `${W}/${workId}/stages/${demo.id}/status`, { token: contractor.token, body: { status: 'IN_PROGRESS' } });
  const s1 = started.json?.stages?.find((s) => s.id === demo.id);
  check('этап взят в работу: проставлено фактическое начало', started.status === 200 && s1?.status === 'IN_PROGRESS' && !!s1?.startedAt && s1?.completedAt === null, `HTTP ${started.status}`);

  const done = await api('POST', `${W}/${workId}/stages/${demo.id}/status`, { token: contractor.token, body: { status: 'DONE' } });
  work = done.json ?? work;
  const s2 = work.stages.find((s) => s.id === demo.id);
  check('этап закрыт: проставлено фактическое окончание, начало сохранено', s2?.status === 'DONE' && !!s2?.completedAt && s2?.startedAt === s1?.startedAt);
  check('прогресс вырос', work.progress?.stagesDone === 1 && work.progress?.stagesTotal === services.length + 1 && work.progress?.percent === Math.round(100 / (services.length + 1)),
    `${work.progress?.stagesDone}/${work.progress?.stagesTotal} = ${work.progress?.percent}%`);

  const reopened = await api('POST', `${W}/${workId}/stages/${demo.id}/status`, { token: client.token, body: { status: 'PLANNED' } });
  const s3 = reopened.json?.stages?.find((s) => s.id === demo.id);
  check('возврат в «запланирован» очищает фактические даты', s3?.status === 'PLANNED' && s3?.startedAt === null && s3?.completedAt === null);
  await api('POST', `${W}/${workId}/stages/${demo.id}/status`, { token: contractor.token, body: { status: 'DONE' } });

  // порядок
  const ids = work.stages.map((s) => s.id);
  const reversedIds = [...ids].reverse();
  const reordered = await api('PUT', `${W}/${workId}/stages/order`, { token: contractor.token, body: { stageIds: reversedIds } });
  work = reordered.json ?? work;
  check('порядок этапов изменён', reordered.status === 200 && work.stages.map((s) => s.id).join() === reversedIds.join(), `HTTP ${reordered.status}`);
  const partial = await api('PUT', `${W}/${workId}/stages/order`, { token: contractor.token, body: { stageIds: ids.slice(1) } });
  check('неполный список этапов → 400', partial.status === 400, `HTTP ${partial.status}`);
  const withForeign = await api('PUT', `${W}/${workId}/stages/order`, { token: contractor.token, body: { stageIds: [...ids.slice(1), 'no-such-stage'] } });
  check('список с чужим этапом → 400', withForeign.status === 400, `HTTP ${withForeign.status}`);

  // задачи
  const stageId = demo.id;
  const t1 = await api('POST', `${W}/${workId}/stages/${stageId}/tasks`, { token: contractor.token, body: { title: 'Снять старую плитку' } });
  const t2 = await api('POST', `${W}/${workId}/stages/${stageId}/tasks`, { token: client.token, body: { title: 'Вывезти мусор' } });
  work = t2.json ?? work;
  const tasks = work.stages.find((s) => s.id === stageId)?.tasks ?? [];
  check('в чек-лист этапа добавлены две задачи (исполнителем и клиентом)', t1.status === 201 && t2.status === 201 && tasks.length === 2 && tasks[0].title === 'Снять старую плитку');

  const doneTask = await api('PATCH', `${W}/${workId}/tasks/${tasks[0].id}`, { token: contractor.token, body: { isDone: true } });
  const st = doneTask.json?.stages?.find((s) => s.id === stageId);
  check('задача отмечена выполненной', doneTask.status === 200 && st?.tasksDone === 1 && st?.tasksTotal === 2 && st?.tasks[0].isDone === true && !!st?.tasks[0].doneAt);
  const strFalse = await api('PATCH', `${W}/${workId}/tasks/${tasks[0].id}`, { token: contractor.token, body: { isDone: 'false' } });
  check('isDone строкой → 400 (строка "false" не станет true)', strFalse.status === 400, `HTTP ${strFalse.status}`);
  const undone = await api('PATCH', `${W}/${workId}/tasks/${tasks[0].id}`, { token: client.token, body: { isDone: false, title: 'Снять плитку и клей' } });
  const st2 = undone.json?.stages?.find((s) => s.id === stageId);
  check('отметка снята, текст изменён', st2?.tasksDone === 0 && st2?.tasks[0].title === 'Снять плитку и клей' && st2?.tasks[0].doneAt === null);
  const noTask = await api('PATCH', `${W}/${workId}/tasks/no-such-task`, { token: client.token, body: { isDone: true } });
  check('задача, которой нет в этом ведении → 404', noTask.status === 404, `HTTP ${noTask.status}`);
  const removedTask = await api('DELETE', `${W}/${workId}/tasks/${tasks[1].id}`, { token: client.token });
  work = removedTask.json ?? work;
  check('задача удалена', removedTask.status === 200 && work.stages.find((s) => s.id === stageId)?.tasks.length === 1);
}

// ----------------------------------------------------------- фотоотчёты
console.log('\n# Фотоотчёты и приватные файлы');
const reportStage = work.stages.find((s) => s.status === 'DONE');
let report;
let fileKey;
{
  const sent = await upload(`${W}/${workId}/reports`, {
    token: contractor.token,
    fields: { stageId: reportStage.id, reportDate: today, text: '  Демонтаж закончен, мусор вывезен  ' },
    files: [
      { name: 'до.png', data: PNG, type: 'image/png' },
      // имя и заявленный тип врут: сервер определяет тип по содержимому
      { name: 'после.exe', data: JPEG, type: 'application/x-msdownload' },
    ],
  });
  report = sent.json;
  check('исполнитель добавил фотоотчёт с двумя фото', sent.status === 201 && report?.files?.length === 2, `HTTP ${sent.status} ${sent.text.slice(0, 120)}`);
  check('отчёт привязан к этапу, дате и автору',
    report?.stage?.id === reportStage.id && report?.reportDate === today && !!report?.author?.id && report?.text === 'Демонтаж закончен, мусор вывезен');
  check('тип файла определён по содержимому', report?.files?.[0]?.mime === 'image/png' && report?.files?.[1]?.mime === 'image/jpeg');
  check('автор может удалить отчёт', report?.canDelete === true);
  check('ключ хранилища наружу не отдаётся', !!report && !sent.text.includes('"key"'));

  const f = report?.files?.[0];
  const url = new URL(f?.url ?? 'http://invalid/');
  check('ссылка на файл временная, со сроком', url.searchParams.has('X-Amz-Signature') && new Date(f?.urlExpiresAt).getTime() > Date.now(), f?.urlExpiresAt);
  check('файл лежит в приватном бакете под works/<ведение>/', url.pathname.includes(`/works/${workId}/`) && !url.pathname.startsWith('/remo/'), url.pathname);

  const got = await fetch(f.url);
  const bytes = Buffer.from(await got.arrayBuffer());
  check('по временной ссылке файл открывается', got.status === 200 && bytes.equals(PNG), `HTTP ${got.status}, ${bytes.length} байт`);
  check('файл отдаётся как image/png с кэшированием', got.headers.get('content-type') === 'image/png' && (got.headers.get('cache-control') ?? '').includes('max-age'),
    `${got.headers.get('content-type')}; ${got.headers.get('cache-control')}`);

  const tampered = new URL(f.url);
  tampered.searchParams.set('X-Amz-Signature', 'a'.repeat(64));
  check('с испорченной подписью не открывается', (await fetch(tampered)).status === 403);
  const unsigned = `${url.origin}${url.pathname}`;
  check('без подписи не открывается', (await fetch(unsigned)).status === 403);

  // ключ объекта: путь после имени бакета
  fileKey = url.pathname.replace(/^\/[^/]+\//, '');
  const name = fileKey.split('/').pop();
  const blocked = [
    ['прямой ключ', `/files/${fileKey}`],
    ['двойной слэш', `/files//${fileKey}`],
    ['закодированный слэш в начале', `/files/%2F${fileKey}`],
    ['закодированный слэш после works', `/files/works%2F${workId}/${name}`],
    ['закодированная буква', `/files/%77orks/${workId}/${name}`],
    ['другой регистр', `/files/Works/${workId}/${name}`],
    ['точка в пути', `/files/./${fileKey}`],
    ['выход на уровень вверх', `/files/projects/../${fileKey}`],
    ['закодированный выход вверх', `/files/projects/%2e%2e/${fileKey}`],
    ['с именем приватного бакета', `/files/remo-private/${fileKey}`],
    ['с именем общего бакета', `/files/remo/${fileKey}`],
  ];
  for (const [label, path] of blocked) {
    const r = await rawGet(path);
    check(`публичный /files не отдаёт файл ведения: ${label}`, r.status !== 200 && !r.body.equals(PNG), `HTTP ${r.status}`);
  }
  const direct = await rawGet(`/files/${fileKey}`);
  check('на прямой ключ ответ 404, как на отсутствующий файл', direct.status === 404, `HTTP ${direct.status}`);

  // клиент видит отчёт
  const seen = await api('GET', `${W}/${workId}/reports`, { token: client.token });
  const mine = seen.json?.items?.find((r) => r.id === report.id);
  check('клиент видит отчёт исполнителя', seen.status === 200 && mine?.files?.length === 2 && mine?.stage?.id === reportStage.id);
  check('чужой отчёт клиент удалить не может (canDelete=false)', mine?.canDelete === false);
  check('ссылка одна и та же при повторном запросе (кэш браузера работает)', mine?.files?.[0]?.url === f.url);
  check('клиент открывает файл по своей ссылке', (await fetch(mine.files[0].url)).status === 200);
  check('в отчётах нет passwordHash и email', !seen.text.includes('passwordHash') && !seen.text.includes('@test.local'));

  const detail = await api('GET', `${W}/${workId}`, { token: client.token });
  check('счётчики отчётов обновились', detail.json?.reportsCount === 1 && detail.json?.stages?.find((s) => s.id === reportStage.id)?.reportsCount === 1);

  // второй отчёт: от клиента, без этапа и без даты
  const second = await upload(`${W}/${workId}/reports`, { token: client.token, files: [{ name: 'вопрос.png', data: PNG }] });
  check('клиент тоже может добавить отчёт; дата по умолчанию сегодня', second.status === 201 && second.json?.reportDate === today && second.json?.stage === null);

  const byStage = await api('GET', `${W}/${workId}/reports?stageId=${reportStage.id}`, { token: client.token });
  check('фильтр отчётов по этапу', byStage.json?.items?.length === 1 && byStage.json.items[0].id === report.id);
  const page1 = await api('GET', `${W}/${workId}/reports?limit=1`, { token: client.token });
  const page2 = await api('GET', `${W}/${workId}/reports?limit=1&cursor=${page1.json?.nextCursor}`, { token: client.token });
  check('отчёты листаются по курсору', page1.json?.items?.length === 1 && !!page1.json?.nextCursor && page2.json?.items?.length === 1 &&
    page2.json.items[0].id !== page1.json.items[0].id && page2.json?.nextCursor === null);

  // отказы
  const before = (await api('GET', `${W}/${workId}/reports`, { token: client.token })).json?.items?.length;
  const notImage = await upload(`${W}/${workId}/reports`, { token: contractor.token, files: [{ name: 'page.jpg', data: Buffer.from('<html><script>alert(1)</script></html>'), type: 'image/jpeg' }] });
  check('HTML под видом jpg → 400', notImage.status === 400, `HTTP ${notImage.status}`);
  const mixed = await upload(`${W}/${workId}/reports`, { token: contractor.token, files: [{ name: 'a.png', data: PNG }, { name: 'doc.pdf', data: Buffer.from('%PDF-1.7 test') }] });
  check('один из файлов не фото → 400, отчёт не создан', mixed.status === 400, `HTTP ${mixed.status}`);
  const empty = await upload(`${W}/${workId}/reports`, { token: contractor.token, fields: { text: 'Без фото' } });
  check('отчёт без фото → 400', empty.status === 400, `HTTP ${empty.status}`);
  const future = await upload(`${W}/${workId}/reports`, { token: contractor.token, fields: { reportDate: shiftDay(today, 1) }, files: [{ name: 'a.png', data: PNG }] });
  check('дата отчёта в будущем → 400', future.status === 400, `HTTP ${future.status}`);
  const badStage = await upload(`${W}/${workId}/reports`, { token: contractor.token, fields: { stageId: 'no-such-stage' }, files: [{ name: 'a.png', data: PNG }] });
  check('отчёт к этапу не из этого ведения → 404', badStage.status === 404, `HTTP ${badStage.status}`);
  const wrongField = await upload(`${W}/${workId}/reports`, { token: contractor.token, files: [{ name: 'a.png', data: PNG, field: 'photo' }] });
  check('файл не в поле files → 400', wrongField.status === 400, `HTTP ${wrongField.status}`);
  const eleven = await upload(`${W}/${workId}/reports`, { token: contractor.token, files: Array.from({ length: 11 }, (_, i) => ({ name: `p${i}.png`, data: PNG })) });
  check('больше 10 фото → 413', eleven.status === 413, `HTTP ${eleven.status}`);
  const huge = await upload(`${W}/${workId}/reports`, {
    token: contractor.token,
    files: [{ name: 'huge.png', data: Buffer.concat([PNG, Buffer.alloc(20 * 1024 * 1024 + 1024)]) }],
  });
  check('файл больше 20 МБ → 413', huge.status === 413, `HTTP ${huge.status}`);
  const json = await api('POST', `${W}/${workId}/reports`, { token: contractor.token, body: { text: 'не multipart' } });
  check('не multipart → 400', json.status === 400, `HTTP ${json.status}`);
  const after = (await api('GET', `${W}/${workId}/reports`, { token: client.token })).json?.items?.length;
  check('после отказов лишних отчётов не появилось', before === after && after === 2, `${before} → ${after}`);
}

// ------------------------------------------------------ посторонние и гость
console.log('\n# Посторонние и гость: отказ на каждом маршруте');
{
  const stage = work.stages[0];
  const task = work.stages.flatMap((s) => s.tasks)[0];
  const routes = [
    ['GET', `${W}/${workId}`],
    ['PATCH', `${W}/${workId}`, { address: 'Чужой адрес' }],
    ['POST', `${W}/${workId}/stages`, { title: 'Чужой этап' }],
    ['PUT', `${W}/${workId}/stages/order`, { stageIds: work.stages.map((s) => s.id) }],
    ['PATCH', `${W}/${workId}/stages/${stage.id}`, { title: 'Чужое название' }],
    ['POST', `${W}/${workId}/stages/${stage.id}/status`, { status: 'DONE' }],
    ['DELETE', `${W}/${workId}/stages/${stage.id}`],
    ['POST', `${W}/${workId}/stages/${stage.id}/tasks`, { title: 'Чужая задача' }],
    ['PATCH', `${W}/${workId}/tasks/${task.id}`, { isDone: true }],
    ['DELETE', `${W}/${workId}/tasks/${task.id}`],
    ['GET', `${W}/${workId}/reports`],
    ['DELETE', `${W}/${workId}/reports/${report.id}`],
    ['GET', `${W}/${workId}/events`],
    ['POST', `${W}/${workId}/comments`, { text: 'Чужой комментарий' }],
  ];
  const strangers = [
    ['гость', undefined, 401],
    ['другой клиент', otherClient.token, 403],
    ['другой исполнитель', otherContractor.token, 403],
  ];
  for (const [who, token, expected] of strangers) {
    const got = [];
    for (const [method, path, body] of routes) {
      const r = await api(method, path, { token, body });
      got.push([`${method} ${path.replace(workId, ':id')}`, r.status, r.text]);
    }
    const wrong = got.filter(([, status]) => status !== expected);
    check(`${who}: ${expected} на всех ${routes.length} маршрутах`, wrong.length === 0, wrong.map(([r, s]) => `${r} → ${s}`).join('; '));
    check(`${who}: в отказах нет данных ведения`, got.every(([, , text]) => !text.includes(run + ', кв. 7')));

    const up = await upload(`${W}/${workId}/reports`, { token, files: [{ name: 'a.png', data: PNG }] });
    check(`${who}: загрузка фото → ${expected}`, up.status === expected, `HTTP ${up.status}`);
  }

  const theirList = await api('GET', W, { token: otherClient.token });
  check('в списке другого клиента этого ведения нет', theirList.status === 200 && Array.isArray(theirList.json) && theirList.json.length === 0);
  const theirList2 = await api('GET', `${W}?projectId=${projectId}`, { token: otherContractor.token });
  check('и у другого исполнителя, даже с фильтром по заказу', theirList2.status === 200 && theirList2.json.length === 0);
  const guestList = await api('GET', W);
  check('список без входа → 401', guestList.status === 401, `HTTP ${guestList.status}`);
  const missing = await api('GET', `${W}/no-such-work`, { token: client.token });
  check('несуществующее ведение → 404', missing.status === 404, `HTTP ${missing.status}`);

  const intact = await api('GET', `${W}/${workId}`, { token: client.token });
  check('после попыток посторонних ведение не изменилось',
    intact.json?.address === ADDRESS && intact.json?.stages?.length === work.stages.length && intact.json?.reportsCount === 2);
}

// ------------------------------------------------------- удаление отчётов
console.log('\n# Удаление отчёта');
{
  const byClient = await api('DELETE', `${W}/${workId}/reports/${report.id}`, { token: client.token });
  check('клиент не может удалить отчёт исполнителя → 403', byClient.status === 403, `HTTP ${byClient.status}`);
  const noReport = await api('DELETE', `${W}/${workId}/reports/no-such-report`, { token: contractor.token });
  check('несуществующий отчёт → 404', noReport.status === 404, `HTTP ${noReport.status}`);

  const url = report.files[0].url;
  const byAuthor = await api('DELETE', `${W}/${workId}/reports/${report.id}`, { token: contractor.token });
  check('автор удалил свой отчёт', byAuthor.status === 200 && byAuthor.json?.ok === true, `HTTP ${byAuthor.status}`);
  const gone = await fetch(url);
  check('файлы удалённого отчёта убраны из хранилища', gone.status === 404, `HTTP ${gone.status}`);
  const left = await api('GET', `${W}/${workId}/reports`, { token: contractor.token });
  check('остался один отчёт', left.json?.items?.length === 1);
}

// ------------------------------------------------------- лента и уведомления
console.log('\n# Лента событий и уведомления');
{
  const c1 = await api('POST', `${W}/${workId}/comments`, { token: client.token, body: { text: '  Когда начнёте электрику?  ' } });
  check('клиент оставил комментарий', c1.status === 201 && c1.json?.type === 'COMMENT' && c1.json?.text === 'Когда начнёте электрику?' && c1.json?.actorRole === 'client', `HTTP ${c1.status}`);
  const c2 = await api('POST', `${W}/${workId}/comments`, { token: client.token, body: { text: 'И пришлите, пожалуйста, смету' } });
  check('второй комментарий подряд', c2.status === 201);
  const emptyComment = await api('POST', `${W}/${workId}/comments`, { token: client.token, body: { text: '   ' } });
  check('пустой комментарий → 400', emptyComment.status === 400, `HTTP ${emptyComment.status}`);

  const feed = await api('GET', `${W}/${workId}/events?limit=100`, { token: contractor.token });
  const items = feed.json?.items ?? [];
  const types = items.map((e) => e.type);
  check('лента отдаётся участнику, новые события сверху', feed.status === 200 && types[0] === 'COMMENT' && types.at(-1) === 'WORK_CREATED', types.slice(0, 4).join(', '));
  const expected = ['WORK_CREATED', 'STAGE_ADDED', 'STAGE_UPDATED', 'STAGE_STATUS_CHANGED', 'STAGES_REORDERED',
    'TASK_ADDED', 'TASK_DONE', 'TASK_REOPENED', 'TASK_UPDATED', 'TASK_REMOVED', 'REPORT_ADDED', 'REPORT_REMOVED', 'COMMENT'];
  const absent = expected.filter((t) => !types.includes(t));
  check('в ленте есть запись на каждое изменение', absent.length === 0, absent.length ? `нет: ${absent.join(', ')}` : `${items.length} событий`);
  const sorted = items.every((e, i) => i === 0 || new Date(items[i - 1].createdAt) >= new Date(e.createdAt));
  check('события упорядочены по времени', sorted);
  check('у события автор и его роль', items.every((e) => !!e.actor?.id && (e.actorRole === 'client' || e.actorRole === 'contractor')));
  check('автор события отдаётся только публичными полями',
    items.every((e) => Object.keys(e.actor).sort().join() === 'avatarUrl,id,name'));
  check('в ленте нет passwordHash, email и ссылок на файлы', !feed.text.includes('passwordHash') && !feed.text.includes('@test.local') && !feed.text.includes('X-Amz-Signature'));
  const statusEvent = items.find((e) => e.type === 'STAGE_STATUS_CHANGED');
  check('событие хранит «было» и «стало»', !!statusEvent?.data?.from && !!statusEvent?.data?.to && !!statusEvent?.data?.title);

  const p1 = await api('GET', `${W}/${workId}/events?limit=3`, { token: client.token });
  const p2 = await api('GET', `${W}/${workId}/events?limit=3&cursor=${p1.json?.nextCursor}`, { token: client.token });
  const ids1 = (p1.json?.items ?? []).map((e) => e.id);
  const ids2 = (p2.json?.items ?? []).map((e) => e.id);
  check('лента листается по курсору без повторов', ids1.length === 3 && ids2.length === 3 && !ids2.some((id) => ids1.includes(id)) &&
    ids1.join() === items.slice(0, 3).map((e) => e.id).join() && ids2.join() === items.slice(3, 6).map((e) => e.id).join());
  const badLimit = await api('GET', `${W}/${workId}/events?limit=1000`, { token: client.token });
  check('слишком большой limit → 400', badLimit.status === 400, `HTTP ${badLimit.status}`);

  const forContractor = (await api('GET', '/notification', { token: contractor.token })).json ?? [];
  const forClient = (await api('GET', '/notification', { token: client.token })).json ?? [];
  const ofWork = (list, kind) => list.filter((n) => n.data?.kind === kind && n.data?.workId === workId);
  check('клиент получил уведомления о статусе этапа и об отчёте', ofWork(forClient, 'WORK_STAGE_STATUS').length >= 1 && ofWork(forClient, 'WORK_REPORT_ADDED').length === 1,
    `статус: ${ofWork(forClient, 'WORK_STAGE_STATUS').length}, отчёт: ${ofWork(forClient, 'WORK_REPORT_ADDED').length}`);
  check('исполнитель получил уведомление об отчёте клиента', ofWork(forContractor, 'WORK_REPORT_ADDED').length === 1);
  check('два комментария подряд дали одно уведомление', ofWork(forContractor, 'WORK_COMMENT').length === 1, `получено ${ofWork(forContractor, 'WORK_COMMENT').length}`);
  check('автор действия сам уведомление не получает', ofWork(forClient, 'WORK_COMMENT').length === 0 && ofWork(forClient, 'WORK_CREATED').length === 0);
  check('в уведомлениях о ведении нет conversationId',
    [...forClient, ...forContractor].filter((n) => n.data?.workId === workId).every((n) => !('conversationId' in n.data)));
}

// ------------------------------------------------------------ паспорт и список
console.log('\n# Паспорт объекта и «Мои объекты»');
{
  const patched = await api('PATCH', `${W}/${workId}`, { token: contractor.token, body: { agreedAmount: 3800000, plannedEndAt: '2027-03-15' } });
  check('исполнитель изменил сумму и срок', patched.status === 200 && patched.json?.agreedAmount === 3800000 && patched.json?.plannedEndAt === '2027-03-15', `HTTP ${patched.status}`);
  const ev = (await api('GET', `${W}/${workId}/events?limit=1`, { token: client.token })).json?.items?.[0];
  check('изменение паспорта записано в ленту с «было» и «стало»',
    ev?.type === 'WORK_UPDATED' && ev?.data?.changes?.agreedAmount?.from === 3500000 && ev?.data?.changes?.agreedAmount?.to === 3800000 &&
    ev?.data?.changes?.plannedEndAt?.to === '2027-03-15' && ev?.actorRole === 'contractor');
  const notified = ((await api('GET', '/notification', { token: client.token })).json ?? []).some((n) => n.data?.kind === 'WORK_UPDATED' && n.data?.workId === workId);
  check('клиент уведомлён об изменении условий', notified);

  const same = await api('PATCH', `${W}/${workId}`, { token: contractor.token, body: { agreedAmount: 3800000 } });
  const ev2 = (await api('GET', `${W}/${workId}/events?limit=1`, { token: client.token })).json?.items?.[0];
  check('повтор того же значения не создаёт событие', same.status === 200 && ev2?.id === ev?.id);

  const clearedAmount = await api('PATCH', `${W}/${workId}`, { token: client.token, body: { agreedAmount: null, plannedStartAt: null } });
  check('null очищает сумму и дату начала', clearedAmount.json?.agreedAmount === null && clearedAmount.json?.plannedStartAt === null);
  const badOrder = await api('PATCH', `${W}/${workId}`, { token: client.token, body: { plannedStartAt: '2027-04-01' } });
  check('начало позже сохранённого окончания → 400', badOrder.status === 400, `HTTP ${badOrder.status}`);
  const nullAddress = await api('PATCH', `${W}/${workId}`, { token: client.token, body: { address: null } });
  check('адрес очистить нельзя → 400', nullAddress.status === 400, `HTTP ${nullAddress.status}`);
  const extra = await api('PATCH', `${W}/${workId}`, { token: contractor.token, body: { projectId: 'other', assignmentId: 'other', createdById: 'x' } });
  check('служебные поля изменить нельзя', extra.status === 200 && extra.json?.project?.id === projectId && extra.json?.assignment?.id === assignmentId);

  for (const [who, u, role] of [['клиента', client, 'client'], ['исполнителя', contractor, 'contractor']]) {
    const list = await api('GET', W, { token: u.token });
    const item = list.json?.find((w) => w.id === workId);
    check(`ведение есть в «Моих объектах» ${who}`, list.status === 200 && item?.viewerRole === role && item?.state === 'ACTIVE' &&
      item?.project?.id === projectId && item?.progress?.stagesTotal === work.stages.length && item?.reportsCount === 1 && !('stages' in item));
    check(`в списке ${who} нет passwordHash и email`, !list.text.includes('passwordHash') && !list.text.includes('@test.local'));
  }
  const detail = await api('GET', `${W}/${workId}`, { token: contractor.token });
  check('в ведении нет passwordHash и email', !detail.text.includes('passwordHash') && !detail.text.includes('@test.local'));
  check('исполнитель видит свою роль', detail.json?.viewerRole === 'contractor' && detail.json?.canWrite === true);
}

// ---------------------------------------------------------- только чтение
console.log('\n# После расторжения и смены исполнителя');
let workId2;
{
  const released = await api('POST', `/api/v1/assignments/${assignmentId}/release`, { token: contractor.token, body: { reason: 'Проверка' } });
  check('сотрудничество расторгнуто', released.status === 200 && released.json?.status === 'RELEASED', `HTTP ${released.status}`);

  const frozen = await api('GET', `${W}/${workId}`, { token: client.token });
  check('ведение стало «расторгнуто», только для чтения', frozen.status === 200 && frozen.json?.state === 'TERMINATED' && frozen.json?.canWrite === false && frozen.json?.isOverdue === false);
  const reads = await Promise.all([
    api('GET', `${W}/${workId}`, { token: contractor.token }),
    api('GET', `${W}/${workId}/reports`, { token: contractor.token }),
    api('GET', `${W}/${workId}/events`, { token: contractor.token }),
    api('GET', W, { token: contractor.token }),
  ]);
  check('бывший исполнитель по-прежнему читает ведение, отчёты и ленту', reads.every((r) => r.status === 200) && reads[3].json?.some((w) => w.id === workId && w.state === 'TERMINATED'));
  check('в отчётах закрытого ведения удалять нечего', reads[1].json?.items?.every((r) => r.canDelete === false));

  const stage = work.stages[0];
  const writes = [
    ['PATCH', `${W}/${workId}`, { address: 'Новый адрес' }],
    ['POST', `${W}/${workId}/stages`, { title: 'Новый этап' }],
    ['POST', `${W}/${workId}/stages/${stage.id}/status`, { status: 'IN_PROGRESS' }],
    ['DELETE', `${W}/${workId}/stages/${stage.id}`],
    ['POST', `${W}/${workId}/stages/${stage.id}/tasks`, { title: 'Задача' }],
    ['POST', `${W}/${workId}/comments`, { text: 'Комментарий' }],
  ];
  const statuses = [];
  for (const [method, path, body] of writes) statuses.push((await api(method, path, { token: client.token, body })).status);
  check('любое изменение закрытого ведения → 409', statuses.every((s) => s === 409), statuses.join(', '));
  const up = await upload(`${W}/${workId}/reports`, { token: contractor.token, files: [{ name: 'a.png', data: PNG }] });
  check('и загрузка фото тоже → 409', up.status === 409, `HTTP ${up.status}`);

  // клиент выбирает другого исполнителя
  const offer2 = await api('POST', '/api/v1/assignments', { token: client.token, body: { projectId, contractorId: otherContractorId } });
  const accepted2 = await api('POST', `/api/v1/assignments/${offer2.json?.id}/accept`, { token: otherContractor.token });
  check('клиент выбрал другого исполнителя, тот принял', accepted2.status === 200 && accepted2.json?.status === 'ACCEPTED', `HTTP ${offer2.status}/${accepted2.status}`);
  const pub = await api('GET', `/projects/${projectId}`);
  check('в заказе теперь записан новый исполнитель', pub.json?.responsibleContractorId === otherContractorId);

  const oldForNew = await api('GET', `${W}/${workId}`, { token: otherContractor.token });
  check('новый исполнитель не видит ведение прежнего → 403', oldForNew.status === 403, `HTTP ${oldForNew.status}`);
  const oldReportsForNew = await api('GET', `${W}/${workId}/reports`, { token: otherContractor.token });
  check('и его фотоотчёты тоже → 403', oldReportsForNew.status === 403, `HTTP ${oldReportsForNew.status}`);
  const newList = await api('GET', `${W}?projectId=${projectId}`, { token: otherContractor.token });
  check('в «Моих объектах» нового исполнителя пусто', newList.json?.length === 0);

  const second = await api('POST', W, { token: otherContractor.token, body: { assignmentId: offer2.json?.id, address: ADDRESS, useServiceTemplate: false } });
  workId2 = second.json?.id;
  check('новый исполнитель создал своё ведение, без шаблона этапов', second.status === 201 && !!workId2 && workId2 !== workId && second.json?.stages?.length === 0 && second.json?.viewerRole === 'contractor', `HTTP ${second.status}`);
  const newForOld = await api('GET', `${W}/${workId2}`, { token: contractor.token });
  check('прежний исполнитель не видит новое ведение → 403', newForOld.status === 403, `HTTP ${newForOld.status}`);
  const clientList = await api('GET', `${W}?projectId=${projectId}`, { token: client.token });
  check('клиент видит оба ведения по заказу: идущее и расторгнутое',
    clientList.json?.length === 2 && clientList.json.find((w) => w.id === workId)?.state === 'TERMINATED' && clientList.json.find((w) => w.id === workId2)?.state === 'ACTIVE');
  check('история работ не смешалась: в новом ведении нет отчётов и событий старого',
    second.json?.reportsCount === 0 && (await api('GET', `${W}/${workId2}/events`, { token: client.token })).json?.items?.length === 1);
}

console.log('\n# После завершения заказа');
{
  const closed = await api('PATCH', `/projects/${projectId}/status`, { token: client.token, body: { status: 'CLOSED' } });
  check('клиент завершил заказ', closed.status === 200 && closed.json?.status === 'CLOSED', `HTTP ${closed.status}`);

  const done = await api('GET', `${W}/${workId2}`, { token: otherContractor.token });
  check('ведение стало «завершено», только для чтения', done.status === 200 && done.json?.state === 'COMPLETED' && done.json?.canWrite === false);
  const write = await api('POST', `${W}/${workId2}/stages`, { token: otherContractor.token, body: { title: 'После завершения' } });
  check('изменение завершённого ведения → 409', write.status === 409, `HTTP ${write.status}`);
  const stillTerminated = await api('GET', `${W}/${workId}`, { token: client.token });
  check('прежнее ведение осталось «расторгнуто»', stillTerminated.json?.state === 'TERMINATED');
}

console.log(`\nПроверок: ${passed + failed}, прошло: ${passed}`);
console.log(failed === 0 ? 'ВСЕ ПРОВЕРКИ ПРОШЛИ' : 'НЕ ПРОШЛО ПРОВЕРОК: ' + failed);
process.exit(failed === 0 ? 0 : 1);
