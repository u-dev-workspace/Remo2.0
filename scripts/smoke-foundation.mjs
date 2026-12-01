// Сквозная проверка «Фундамента»: доступ к чужим данным и выбор исполнителя.
//
// Запуск против ЛОКАЛЬНОГО API (никогда не против боевого: скрипт создаёт
// пользователей, проекты и компании):
//
//   docker compose up -d mysql minio
//   node_modules/.bin/prisma migrate deploy
//   node dist/src/main            # в другом терминале
//   node scripts/smoke-foundation.mjs [http://127.0.0.1:8080]
//
// Создаёт тестовые учётки со случайными паролями; пароли никуда не выводит.
// Код выхода 0, если все проверки прошли.
import { randomBytes } from 'node:crypto';

const BASE = process.argv[2] ?? 'http://127.0.0.1:8080';
const { hostname } = new URL(BASE);
if (hostname !== '127.0.0.1' && hostname !== 'localhost') {
  console.error('Скрипт создаёт тестовые данные и запускается только против локального API (127.0.0.1 или localhost).');
  process.exit(2);
}
const run = randomBytes(4).toString('hex');
let failed = 0;

function check(name, ok, detail = '') {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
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
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* не JSON */ }
  return { status: res.status, json, text };
}

async function register(label, extra = {}) {
  const email = `${label}.${run}@test.local`;
  const password = randomBytes(9).toString('base64url');
  const r = await api('POST', '/api/v1/auth/register', {
    body: { email, password, name: `Тест ${label}`, ...extra },
  });
  return { r, email, password, token: r.json?.accessToken };
}

function payload(token) {
  return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
}

// ---------------------------------------------------------------- регистрация
console.log('\n# Регистрация');
{
  const admin = await register('admin-attempt', { role: 'ADMIN' });
  check('регистрация с role=ADMIN отклонена', admin.r.status === 400, `HTTP ${admin.r.status}`);

  const business = await register('business-attempt', { role: 'BUSINESS' });
  check('регистрация с role=BUSINESS отклонена', business.r.status === 400, `HTTP ${business.r.status}`);

  const short = await api('POST', '/api/v1/auth/register', {
    body: { email: `short.${run}@test.local`, password: '12345', name: 'Тест' },
  });
  check('пароль короче 6 символов отклонён', short.status === 400, `HTTP ${short.status}`);
}

const clientA = await register('client-a', { role: 'CLIENT', cityId: 'no-such-city' });
check('клиент А зарегистрирован (как шлют фронты: с cityId)', clientA.r.status === 201 && !!clientA.token, `HTTP ${clientA.r.status}`);
check('роль в токене клиента А — CLIENT', clientA.token && payload(clientA.token).role === 'CLIENT');

const clientB = await register('client-b'); // без role: по умолчанию CLIENT
check('без role регистрируется CLIENT', clientB.token && payload(clientB.token).role === 'CLIENT');

const contractor = await register('contractor', { role: 'CONTRACTOR' });
check('исполнитель зарегистрирован', contractor.token && payload(contractor.token).role === 'CONTRACTOR');
const contractor2 = await register('contractor-2', { role: 'CONTRACTOR' });

{
  const login = await api('POST', '/api/v1/auth/login', { body: { email: clientA.email, password: clientA.password } });
  check('вход работает', login.status === 201 && !!login.json?.accessToken, `HTTP ${login.status}`);
  const bad = await api('POST', '/api/v1/auth/login', { body: { email: clientA.email, password: 'wrong' } });
  check('неверный пароль → 401', bad.status === 401, `HTTP ${bad.status}`);
  const patch = await api('PATCH', '/api/v1/auth/me', { token: clientA.token, body: { cityId: 'x' } });
  check('PATCH /auth/me { cityId } (так делают фронты) не падает', patch.status === 200, `HTTP ${patch.status}`);
  check('PATCH /auth/me не отдаёт passwordHash', !patch.text.includes('passwordHash'));
}

const me = async (u) => (await api('GET', '/api/v1/auth/me', { token: u.token })).json;
const contractorProfile = (await api('GET', '/api/v1/contractor-profile/me', { token: contractor.token })).json;
const contractor2Profile = (await api('GET', '/api/v1/contractor-profile/me', { token: contractor2.token })).json;
const contractorId = contractorProfile?.id;
const contractor2Id = contractor2Profile?.id;
check('у исполнителя есть профиль', !!contractorId && !!contractor2Id);

// ------------------------------------------------------------- чужие проекты
console.log('\n# Доступ к чужому проекту');
const created = await api('POST', '/projects', {
  token: clientA.token,
  body: { title: `Ремонт кухни ${run}`, description: 'Тестовый проект для проверки доступа' },
});
const projectId = created.json?.id;
check('клиент А создал проект', created.status === 201 && !!projectId, `HTTP ${created.status}, статус ${created.json?.status}`);

{
  const del = await api('DELETE', `/projects/${projectId}`, { token: clientB.token });
  check('клиент Б не может удалить проект А', del.status === 403, `HTTP ${del.status}`);

  const st = await api('PATCH', `/projects/${projectId}/status`, { token: clientB.token, body: { status: 'ARCHIVED' } });
  check('клиент Б не может сменить статус проекта А', st.status === 403, `HTTP ${st.status}`);

  const stC = await api('PATCH', `/projects/${projectId}/status`, { token: contractor.token, body: { status: 'CLOSED' } });
  check('исполнитель не может сменить статус проекта А', stC.status === 403, `HTTP ${stC.status}`);

  const cover = await api('PATCH', `/projects/${projectId}/cover/some-id`, { token: clientB.token });
  check('клиент Б не может сменить обложку проекта А', cover.status === 403, `HTTP ${cover.status}`);

  const noAuth = await api('DELETE', `/projects/${projectId}`);
  check('без входа удалить нельзя', noAuth.status === 401, `HTTP ${noAuth.status}`);

  const missing = await api('DELETE', `/projects/does-not-exist`, { token: clientB.token });
  check('несуществующий проект → 404', missing.status === 404, `HTTP ${missing.status}`);

  const manual = await api('PATCH', `/projects/${projectId}/status`, { token: clientA.token, body: { status: 'IN_PROGRESS' } });
  check('владелец не может вручную поставить IN_PROGRESS', manual.status === 400, `HTTP ${manual.status}`);

  const pub = await api('GET', `/projects/${projectId}`);
  check('проект по-прежнему читается без входа', pub.status === 200, `HTTP ${pub.status}`);

  const presign = await api('POST', '/api/v1/uploads/presign', {
    token: clientB.token,
    body: { projectId, mime: 'image/jpeg', sizeBytes: 1000 },
  });
  check('клиент Б не получает ссылку на загрузку в проект А', presign.status === 403, `HTTP ${presign.status}`);
}

// ------------------------------------------------------------ удаление проекта
console.log('\n# Удаление проекта');
{
  const mk = async () => (await api('POST', '/projects', { token: clientA.token, body: { title: `Удаление ${run}`, description: 'проверка' } })).json?.id;

  const plain = await mk();
  const delPlain = await api('DELETE', `/projects/${plain}`, { token: clientA.token });
  check('владелец удаляет проект без переписки', delPlain.status === 200, `HTTP ${delPlain.status}`);

  const talked = await mk();
  await api('POST', `/api/v1/conversations/${talked}/contact`, { token: contractor.token });
  const delTalked = await api('DELETE', `/projects/${talked}`, { token: clientA.token });
  check('проект с перепиской: понятный 409, а не 500', delTalked.status === 409, `HTTP ${delTalked.status}`);
}

// ---------------------------------------------------------------- справочники
console.log('\n# Справочники');
{
  const list = await api('GET', '/api/v1/categories');
  check('чтение категорий открыто', list.status === 200, `HTTP ${list.status}`);
  const anon = await api('POST', '/api/v1/categories', { body: { name: `cat-${run}` } });
  check('создать категорию без входа нельзя', anon.status === 401, `HTTP ${anon.status}`);
  const asClient = await api('POST', '/api/v1/categories', { token: clientA.token, body: { name: `cat-${run}` } });
  check('создать категорию клиенту нельзя', asClient.status === 403, `HTTP ${asClient.status}`);
  const svc = await api('PUT', '/api/v1/services/some-id/cover', { body: { isCover: true } });
  check('изменить услугу без входа нельзя', svc.status === 401, `HTTP ${svc.status}`);
  const svcList = await api('GET', '/api/v1/services');
  check('чтение услуг открыто', svcList.status === 200, `HTTP ${svcList.status}`);
}

// ------------------------------------------------------- переписка и утечки
console.log('\n# Переписка');
const contact = await api('POST', `/api/v1/conversations/${projectId}/contact`, { token: contractor.token });
const conversationId = contact.json?.id;
check('исполнитель откликнулся на проект', (contact.status === 201 || contact.status === 200) && !!conversationId, `HTTP ${contact.status}`);

for (const [who, u] of [['клиента', clientA], ['исполнителя', contractor]]) {
  const mine = await api('GET', '/api/v1/conversations/mine', { token: u.token });
  check(`список переписок ${who} отдаётся`, mine.status === 200 && mine.json?.items?.length >= 1, `HTTP ${mine.status}`);
  check(`в списке переписок ${who} нет passwordHash`, !mine.text.includes('passwordHash'));
  check(`в списке переписок ${who} нет email собеседника`, !mine.text.includes('@test.local'));
  const item = mine.json?.items?.[0];
  check(`в списке переписок ${who} есть id и имя участников`,
    !!item?.client?.id && 'name' in (item?.client ?? {}) && !!item?.contractor?.user?.id);
}

// ------------------------------------------------------------------- отзывы
console.log('\n# Отзывы до выбора исполнителя');
{
  const stranger = await api('POST', '/reviews', {
    token: clientB.token,
    body: { contractorId, projectId, rating: 5, text: 'Отзыв по чужому проекту' },
  });
  check('отзыв по чужому проекту запрещён', stranger.status === 403, `HTTP ${stranger.status}`);

  const noTalk = await api('POST', '/reviews', {
    token: clientA.token,
    body: { contractorId: contractor2Id, projectId, rating: 5, text: 'С этим исполнителем не общались' },
  });
  check('отзыв исполнителю без переписки запрещён', noTalk.status === 403, `HTTP ${noTalk.status}`);
}

// -------------------------------------------------------- выбор исполнителя
console.log('\n# Выбор исполнителя');
const inSearch = async () => {
  const s = await api('GET', '/api/v1/search/projects?take=100');
  return (s.json?.items ?? []).some((p) => p.id === projectId);
};
check('открытый проект виден в поиске', await inSearch());

{
  const byB = await api('POST', '/api/v1/assignments', { token: clientB.token, body: { projectId, contractorId } });
  check('клиент Б не может выбрать исполнителя по проекту А', byB.status === 403, `HTTP ${byB.status}`);

  const noConv = await api('POST', '/api/v1/assignments', { token: clientA.token, body: { projectId, contractorId: contractor2Id } });
  check('нельзя выбрать исполнителя без переписки', noConv.status === 400, `HTTP ${noConv.status}`);
}

// 1) предложение → отклонение
let offer = await api('POST', '/api/v1/assignments', { token: clientA.token, body: { projectId, contractorId } });
check('клиент А предложил исполнителю проект', offer.status === 201 && offer.json?.status === 'PENDING', `HTTP ${offer.status}`);
check('в ответе назначения нет passwordHash и email', !offer.text.includes('passwordHash') && !offer.text.includes('@test.local'));

{
  const dup = await api('POST', '/api/v1/assignments', { token: clientA.token, body: { projectId, contractorId } });
  check('второе активное предложение → 409', dup.status === 409, `HTTP ${dup.status}`);

  const byClient = await api('POST', `/api/v1/assignments/${offer.json.id}/accept`, { token: clientA.token });
  check('клиент не может принять за исполнителя', byClient.status === 403, `HTTP ${byClient.status}`);

  const byOther = await api('POST', `/api/v1/assignments/${offer.json.id}/accept`, { token: contractor2.token });
  check('другой исполнитель не может принять чужое предложение', byOther.status === 403, `HTTP ${byOther.status}`);

  const seenByOther = await api('GET', `/api/v1/assignments?projectId=${projectId}`, { token: contractor2.token });
  check('другой исполнитель не видит чужих назначений', seenByOther.status === 200 && seenByOther.json?.length === 0);

  const notifs = await api('GET', '/notification?onlyUnread=true', { token: contractor.token });
  const alert = (notifs.json ?? []).find((n) => n.type === 'ALERT' && n.data?.assignmentId === offer.json.id);
  check('исполнитель получил алерт с предложением', !!alert && alert.status === 'PENDING');

  const declined = await api('POST', `/api/v1/assignments/${offer.json.id}/decline`, { token: contractor.token });
  check('исполнитель отклонил предложение', declined.status === 200 && declined.json?.status === 'DECLINED', `HTTP ${declined.status}`);

  const after = await api('GET', '/notification', { token: contractor.token });
  const closed = (after.json ?? []).find((n) => n.id === alert?.id);
  check('алерт закрыт после отклонения', closed?.status === 'REJECTED', `статус ${closed?.status}`);

  const p = await api('GET', `/projects/${projectId}`);
  check('после отклонения проект остаётся открытым', ['OPEN', 'IN_TALK'].includes(p.json?.status), `статус ${p.json?.status}`);
}

// 2) предложение → отзыв клиентом
offer = await api('POST', '/api/v1/assignments', { token: clientA.token, body: { projectId, contractorId } });
check('повторное предложение после отклонения возможно', offer.status === 201, `HTTP ${offer.status}`);
{
  const cancelled = await api('POST', `/api/v1/assignments/${offer.json.id}/cancel`, { token: clientA.token });
  check('клиент отозвал предложение', cancelled.status === 200 && cancelled.json?.status === 'CANCELLED', `HTTP ${cancelled.status}`);
  const late = await api('POST', `/api/v1/assignments/${offer.json.id}/accept`, { token: contractor.token });
  check('принять отозванное предложение нельзя → 409', late.status === 409, `HTTP ${late.status}`);
}

// 3) предложение → принятие кнопкой в уведомлении (старый путь фронтов)
offer = await api('POST', '/api/v1/assignments', { token: clientA.token, body: { projectId, contractorId } });
{
  const notifs = await api('GET', '/notification?onlyUnread=true', { token: contractor.token });
  const alert = (notifs.json ?? []).find((n) => n.type === 'ALERT' && n.data?.assignmentId === offer.json.id);
  const respond = await api('POST', `/notification/${alert?.id}/respond`, { token: contractor.token, body: { decision: 'ACCEPT' } });
  check('«Принять» в уведомлении сработало', respond.status === 201 && respond.json?.status === 'ACCEPTED', `HTTP ${respond.status}`);

  const a = await api('GET', `/api/v1/assignments/${offer.json.id}`, { token: clientA.token });
  check('назначение принято', a.json?.status === 'ACCEPTED', `статус ${a.json?.status}`);

  const p = await api('GET', `/projects/${projectId}`);
  check('проект перешёл в IN_PROGRESS', p.json?.status === 'IN_PROGRESS', `статус ${p.json?.status}`);
  check('в проекте записан исполнитель', p.json?.responsibleContractorId === contractorId && p.json?.responsibleContractor?.id === contractorId);
  check('в публичной карточке проекта нет passwordHash и email', !p.text.includes('passwordHash') && !p.text.includes('@test.local'));
  check('проект в работе пропал из поиска', !(await inSearch()));

  const clientNotifs = await api('GET', '/notification', { token: clientA.token });
  check('клиент получил уведомление о принятии',
    (clientNotifs.json ?? []).some((n) => n.data?.kind === 'ASSIGNMENT_ACCEPTED' && n.data?.assignmentId === offer.json.id));

  const second = await api('POST', '/api/v1/assignments', { token: clientA.token, body: { projectId, contractorId } });
  check('выбрать исполнителя для проекта в работе нельзя', second.status === 400, `HTTP ${second.status}`);

  const archive = await api('PATCH', `/projects/${projectId}/status`, { token: clientA.token, body: { status: 'ARCHIVED' } });
  check('проект в работе нельзя убрать в архив', archive.status === 400, `HTTP ${archive.status}`);
}

// 4) расторжение → проект снова открыт
{
  const byStranger = await api('POST', `/api/v1/assignments/${offer.json.id}/release`, { token: clientB.token, body: {} });
  check('посторонний не может расторгнуть', byStranger.status === 403, `HTTP ${byStranger.status}`);

  const released = await api('POST', `/api/v1/assignments/${offer.json.id}/release`, {
    token: contractor.token,
    body: { reason: 'Проверка расторжения' },
  });
  check('исполнитель расторг сотрудничество', released.status === 200 && released.json?.status === 'RELEASED', `HTTP ${released.status}`);
  const p = await api('GET', `/projects/${projectId}`);
  check('после расторжения проект OPEN и без исполнителя', p.json?.status === 'OPEN' && p.json?.responsibleContractorId === null, `статус ${p.json?.status}`);
  check('проект вернулся в поиск', await inSearch());
}

// 5) снова выбрать → принять напрямую → завершить → отзыв
offer = await api('POST', '/api/v1/assignments', { token: clientA.token, body: { projectId, contractorId } });
{
  const accepted = await api('POST', `/api/v1/assignments/${offer.json.id}/accept`, { token: contractor.token });
  check('исполнитель принял предложение напрямую', accepted.status === 200 && accepted.json?.status === 'ACCEPTED', `HTTP ${accepted.status}`);

  const notifs = await api('GET', '/notification', { token: contractor.token });
  const alert = (notifs.json ?? []).find((n) => n.type === 'ALERT' && n.data?.assignmentId === offer.json.id);
  check('алерт закрыт после прямого принятия', alert?.status === 'ACCEPTED', `статус ${alert?.status}`);

  const closeByContractor = await api('PATCH', `/projects/${projectId}/status`, { token: contractor.token, body: { status: 'CLOSED' } });
  check('исполнитель не может завершить проект за клиента', closeByContractor.status === 403, `HTTP ${closeByContractor.status}`);

  const closed = await api('PATCH', `/projects/${projectId}/status`, { token: clientA.token, body: { status: 'CLOSED' } });
  check('клиент завершил проект', closed.status === 200 && closed.json?.status === 'CLOSED', `HTTP ${closed.status}`);

  const a = await api('GET', `/api/v1/assignments/${offer.json.id}`, { token: clientA.token });
  check('назначение стало COMPLETED', a.json?.status === 'COMPLETED', `статус ${a.json?.status}`);

  const wrong = await api('POST', '/reviews', {
    token: clientA.token,
    body: { contractorId: contractor2Id, projectId, rating: 5, text: 'Не тому исполнителю' },
  });
  check('отзыв не тому исполнителю запрещён', wrong.status === 403, `HTTP ${wrong.status}`);

  const review = await api('POST', '/reviews', {
    token: clientA.token,
    body: { contractorId, projectId, rating: 5, text: 'Работа выполнена в срок, всё отлично' },
  });
  check('клиент оставил отзыв своему исполнителю', review.status === 201, `HTTP ${review.status}`);
}

// ------------------------------------------------------------------ компании
console.log('\n# Компании');
{
  const company = await api('POST', '/companies', { token: clientA.token, body: { name: `Компания ${run}`, purpose: 'SERVICES' } });
  const companyId = company.json?.id;
  check('клиент А создал компанию', company.status === 201 && !!companyId, `HTTP ${company.status}`);

  const list = await api('GET', `/companies/${companyId}/employees`, { token: clientB.token });
  check('посторонний не видит сотрудников чужой компании', list.status === 403, `HTTP ${list.status}`);

  const add = await api('POST', `/companies/${companyId}/employees`, { token: clientB.token, body: { email: `intruder.${run}@test.local` } });
  check('посторонний не может добавить сотрудника', add.status === 403, `HTTP ${add.status}`);

  const own = await api('GET', `/companies/${companyId}/employees`, { token: clientA.token });
  check('владелец видит сотрудников', own.status === 200 && own.json?.length === 1, `HTTP ${own.status}`);
  check('в списке сотрудников нет passwordHash', !own.text.includes('passwordHash'));

  const added = await api('POST', `/companies/${companyId}/employees`, { token: clientA.token, body: { email: `employee.${run}@test.local` } });
  check('владелец добавил сотрудника', added.status === 201 && !!added.json?.employee?.id, `HTTP ${added.status}`);
  check('в ответе добавления нет passwordHash', !added.text.includes('passwordHash'));

  const remove = await api('DELETE', `/companies/employees/${added.json?.employee?.id}`, { token: clientB.token });
  check('посторонний не может удалить сотрудника', remove.status === 403, `HTTP ${remove.status}`);
}

// ------------------------------------------------------------------- витрина
console.log('\n# Витрина');
{
  const set = await api('POST', `/ShowCases/projects/${projectId}/showcase`, { token: clientB.token, body: { items: [] } });
  check('посторонний не может менять витрину проекта', set.status === 403, `HTTP ${set.status}`);
  const setC = await api('POST', `/ShowCases/contractors/${contractorId}/showcase`, { token: contractor2.token, body: { items: [] } });
  check('другой исполнитель не может менять чужую витрину', setC.status === 403, `HTTP ${setC.status}`);
  // у владельца guard пропускает: дальше честный 404 «нет такого элемента», а не 403
  const own = await api('DELETE', `/ShowCases/contractors/${contractorId}/showcase/no-such-item`, { token: contractor.token });
  check('исполнителя к своей витрине пускает (404 вместо 403)', own.status === 404, `HTTP ${own.status}`);
  const ownProject = await api('DELETE', `/ShowCases/projects/${projectId}/showcase/no-such-item`, { token: clientA.token });
  check('владельца проекта к витрине проекта пускает (404 вместо 403)', ownProject.status === 404, `HTTP ${ownProject.status}`);
}

console.log(`\n${failed === 0 ? 'ВСЕ ПРОВЕРКИ ПРОШЛИ' : 'НЕ ПРОШЛО ПРОВЕРОК: ' + failed}`);
process.exit(failed === 0 ? 0 : 1);
