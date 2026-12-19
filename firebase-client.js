import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.1.0/firebase-app.js';
import {
  createUserWithEmailAndPassword,
  deleteUser,
  EmailAuthProvider,
  getAuth,
  onAuthStateChanged,
  reauthenticateWithCredential,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut,
  updatePassword,
  updateProfile,
} from 'https://www.gstatic.com/firebasejs/13.1.0/firebase-auth.js';
import {
  addDoc,
  arrayRemove,
  arrayUnion,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  getFirestore,
  limit,
  onSnapshot,
  query,
  orderBy,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'https://www.gstatic.com/firebasejs/13.1.0/firebase-firestore.js';

const firebaseConfig = {
  apiKey: 'AIzaSyARelDZFRbxmVZL2eUt7XRTdPF9oZEvE9Y',
  authDomain: 'molbank.firebaseapp.com',
  projectId: 'molbank',
  storageBucket: 'molbank.firebasestorage.app',
  messagingSenderId: '646273070458',
  appId: '1:646273070458:web:46deb8e9f54125274a52c3',
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

async function createAccount({ name, email, password, role }) {
  const credential = await createUserWithEmailAndPassword(auth, email, password);
  try {
    await updateProfile(credential.user, { displayName: name });
    await setDoc(doc(db, 'users', credential.user.uid), {
      uid: credential.user.uid,
      name,
      email: credential.user.email,
      role,
      createdAt: serverTimestamp(),
    });
    return credential.user;
  } catch (error) {
    await credential.user.delete().catch(() => {});
    throw error;
  }
}

async function signIn(email, password) {
  const credential = await signInWithEmailAndPassword(auth, email, password);
  const profile = await getDoc(doc(db, 'users', credential.user.uid));
  if (!profile.exists()) {
    await signOut(auth);
    throw new Error('PROFILE_NOT_FOUND');
  }
  return { user: credential.user, profile: profile.data() };
}

async function sendPasswordReset(email) {
  return sendPasswordResetEmail(auth, email);
}

async function reauthenticateAccount(currentPassword) {
  const user = requireUser();
  if (!user.email) throw new Error('EMAIL_SIGN_IN_REQUIRED');
  const credential = EmailAuthProvider.credential(user.email, currentPassword);
  await reauthenticateWithCredential(user, credential);
  return user.email;
}

async function changeAccountPassword(currentPassword, newPassword) {
  if (String(newPassword || '').length < 6) throw new Error('WEAK_ACCOUNT_PASSWORD');
  await reauthenticateAccount(currentPassword);
  await updatePassword(requireUser(), newPassword);
}

async function deleteAccount(currentPassword) {
  const user = requireUser();
  const userRef = doc(db, 'users', user.uid);
  const profileSnapshot = await getDoc(userRef);
  if (!profileSnapshot.exists()) throw new Error('PROFILE_NOT_FOUND');
  const profile = profileSnapshot.data();

  await reauthenticateAccount(currentPassword);

  if (profile.role === 'professor') {
    const ownedRooms = await getDocs(query(collection(db, 'rooms'), where('teacherUid', '==', user.uid)));
    for (const room of ownedRooms.docs) await deleteRoom(room.id);
  } else if (profile.role === 'aluno') {
    const roomCodes = [...new Set(profile.roomCodes || [])].filter(Boolean);
    for (const roomCode of roomCodes) {
      const memberRef = doc(db, 'rooms', roomCode, 'members', user.uid);
      const memberSnapshot = await getDoc(memberRef);

      if (memberSnapshot.exists()) {
        const announcements = await getDocs(collection(db, 'rooms', roomCode, 'announcements'));
        for (const announcement of announcements.docs) {
          const ownComments = await getDocs(query(
            collection(db, 'rooms', roomCode, 'announcements', announcement.id, 'comments'),
            where('autorUid', '==', user.uid),
          ));
          await Promise.all(ownComments.docs.map((comment) => deleteDoc(comment.ref)));
        }
        await deleteDoc(memberRef);
      }
      await deleteDoc(doc(db, 'rooms', roomCode, 'leaderboard', user.uid)).catch(() => {});

      const ownRequests = await getDocs(query(
        collection(db, 'rooms', roomCode, 'storeRequests'),
        where('memberUid', '==', user.uid),
      ));
      await Promise.all(ownRequests.docs.map((request) => deleteDoc(request.ref)));
      const ownAbsenceRequests = await getDocs(query(
        collection(db, 'rooms', roomCode, 'absenceRequests'),
        where('studentUid', '==', user.uid),
      ));
      await Promise.all(ownAbsenceRequests.docs.map((request) => deleteDoc(request.ref)));
    }
  } else {
    throw new Error('PROFILE_NOT_FOUND');
  }

  const restorableProfile = {
    uid: user.uid,
    name: profile.name || user.displayName || 'Usuário',
    email: user.email || profile.email || '',
    role: profile.role,
    createdAt: profile.createdAt || serverTimestamp(),
  };
  await deleteDoc(userRef);
  try {
    await deleteUser(user);
  } catch (error) {
    await setDoc(userRef, restorableProfile).catch(() => {});
    throw error;
  }
}

async function updateAccountName(name, role, roomCodes = []) {
  const user = requireUser();
  const cleanName = String(name || '').trim();
  if (cleanName.length < 2 || cleanName.length > 80) throw new Error('INVALID_PROFILE_NAME');
  if (!['aluno', 'professor'].includes(role)) throw new Error('INVALID_PROFILE_ROLE');

  const batch = writeBatch(db);
  const userRef = doc(db, 'users', user.uid);
  const profileSnapshot = await getDoc(userRef);
  if (!profileSnapshot.exists() || profileSnapshot.data().role !== role) throw new Error('PROFILE_NOT_FOUND');
  batch.update(userRef, { name: cleanName });
  let codes = [...new Set(roomCodes)].filter(Boolean);
  if (role === 'aluno') codes = [...new Set([...codes, ...(profileSnapshot.data().roomCodes || [])])];
  else {
    const ownedRooms = await getDocs(query(collection(db, 'rooms'), where('teacherUid', '==', user.uid)));
    codes = [...new Set([...codes, ...ownedRooms.docs.map(room => room.id)])];
  }
  const uniqueCodes = codes;
  for (const code of uniqueCodes) {
    if (role === 'aluno') {
      const memberRef = doc(db, 'rooms', code, 'members', user.uid);
      if ((await getDoc(memberRef)).exists()) {
        batch.update(memberRef, { nome: cleanName });
        batch.set(doc(db, 'rooms', code, 'leaderboard', user.uid), { uid: user.uid, nome: cleanName }, { merge: true });
      }
    } else {
      const roomRef = doc(db, 'rooms', code);
      const room = await getDoc(roomRef);
      if (room.exists() && room.data().teacherUid === user.uid) batch.update(roomRef, { teacherName: cleanName });
    }
  }

  const oldDisplayName = user.displayName || '';
  await updateProfile(user, { displayName: cleanName });
  try {
    await batch.commit();
  } catch (error) {
    await updateProfile(user, { displayName: oldDisplayName }).catch(() => {});
    throw error;
  }
}

function requireUser() {
  if (!auth.currentUser) throw new Error('NOT_SIGNED_IN');
  return auth.currentUser;
}

async function getRoom(code) {
  const snapshot = await getDoc(doc(db, 'rooms', code));
  return snapshot.exists() ? { ...snapshot.data(), code: snapshot.id } : null;
}

async function getRoomMembers(code) {
  const snapshot = await getDocs(collection(db, 'rooms', code, 'members'));
  return snapshot.docs.map((member) => ({ ...member.data(), uid: member.id }));
}

async function getRoomLeaderboard(code) {
  const snapshot = await getDocs(query(collection(db, 'rooms', code, 'leaderboard'), orderBy('coins', 'desc'), limit(100)));
  return snapshot.docs.map((item) => ({ ...item.data(), uid: item.id, isMe: item.id === auth.currentUser?.uid }));
}

function subscribeRoomMember(code, memberId, onChange, onError) {
  return onSnapshot(doc(db, 'rooms', code, 'members', memberId), (snapshot) => {
    onChange(snapshot.exists() ? { ...snapshot.data(), uid: snapshot.id } : null);
  }, onError);
}

function subscribeRoomLeaderboard(code, onChange, onError) {
  const leaderboardQuery = query(collection(db, 'rooms', code, 'leaderboard'), orderBy('coins', 'desc'), limit(100));
  return onSnapshot(leaderboardQuery, (snapshot) => {
    onChange(snapshot.docs.map((item) => ({ ...item.data(), uid: item.id, isMe: item.id === auth.currentUser?.uid })));
  }, onError);
}

function subscribeRoomMembers(code, onChange, onError) {
  return onSnapshot(collection(db, 'rooms', code, 'members'), (snapshot) => {
    onChange(snapshot.docs.map((member) => ({ ...member.data(), uid: member.id })));
  }, onError);
}

async function updateMemberProgress(code, memberId, progress) {
  requireUser();
  const batch = writeBatch(db);
  batch.update(doc(db, 'rooms', code, 'members', memberId), {
    ...progress,
    updatedAt: serverTimestamp(),
  });
  batch.set(doc(db, 'rooms', code, 'leaderboard', memberId), {
    uid: memberId,
    nome: String(progress.nome || ''),
    coins: Math.max(0, Number(progress.coins) || 0),
  }, { merge: true });
  await batch.commit();
}

async function updateMemberAvisosSeen(code, memberId, avisosSeen) {
  const user = requireUser();
  if (user.uid !== memberId) throw new Error('NOT_YOUR_MEMBER_RECORD');
  await updateDoc(doc(db, 'rooms', code, 'members', memberId), { avisosSeen });
}

async function updateMemberActivitySeenAt(code, memberId, activitySeenAt) {
  const user = requireUser();
  if (user.uid !== memberId) throw new Error('NOT_YOUR_MEMBER_RECORD');
  await updateDoc(doc(db, 'rooms', code, 'members', memberId), { activitySeenAt: Number(activitySeenAt) || 0 });
}

async function updateRoomTeacherAlertsSeen(code, seenAt) {
  requireUser();
  await updateDoc(doc(db, 'rooms', code), { teacherAlertsSeenAt: seenAt });
}

async function updateRoomTeacherNotifRead(code, readState, seenAt = null) {
  requireUser();
  const update = { teacherNotifRead: readState };
  if (Number.isFinite(seenAt)) update.teacherAlertsSeenAt = seenAt;
  await updateDoc(doc(db, 'rooms', code), update);
}

async function clearRoomTeacherNotifHistory(code, clearedAt) {
  requireUser();
  await updateDoc(doc(db, 'rooms', code), { teacherNotifHistoryClearedAt: clearedAt });
}

async function getRoomAnnouncements(code) {
  const snapshot = await getDocs(collection(db, 'rooms', code, 'announcements'));
  return snapshot.docs.map((announcement) => ({ ...announcement.data(), id: Number(announcement.id) || announcement.id, comments: [] }));
}

async function saveRoomAnnouncement(code, announcement) {
  requireUser();
  const { comments, id, ...data } = announcement;
  await setDoc(doc(db, 'rooms', code, 'announcements', String(announcement.id)), data);
}

async function deleteRoomAnnouncement(code, announcementId) {
  requireUser();
  const comments = await getDocs(collection(db, 'rooms', code, 'announcements', String(announcementId), 'comments'));
  await Promise.all(comments.docs.map((comment) => deleteDoc(comment.ref)));
  await deleteDoc(doc(db, 'rooms', code, 'announcements', String(announcementId)));
}

function subscribeRoomAnnouncements(code, onChange, onError) {
  return onSnapshot(collection(db, 'rooms', code, 'announcements'), (snapshot) => {
    onChange(snapshot.docs.map((announcement) => ({ ...announcement.data(), id: Number(announcement.id) || announcement.id, comments: [] })));
  }, onError);
}

function subscribeAnnouncementComments(code, announcementId, onChange, onError) {
  return onSnapshot(collection(db, 'rooms', code, 'announcements', String(announcementId), 'comments'), (snapshot) => {
    onChange(snapshot.docs.map((comment) => ({ ...comment.data(), id: Number(comment.id) || comment.id })));
  }, onError);
}

async function createAnnouncementComment(code, announcementId, comment) {
  const user = requireUser();
  const { id, ...data } = comment;
  await setDoc(doc(db, 'rooms', code, 'announcements', String(announcementId), 'comments', String(comment.id)), {
    ...data,
    autorUid: user.uid,
  });
}

async function deleteAnnouncementComment(code, announcementId, commentId) {
  requireUser();
  await deleteDoc(doc(db, 'rooms', code, 'announcements', String(announcementId), 'comments', String(commentId)));
}

async function requestMemberMission(code, memberId, mission, activity) {
  const user = requireUser();
  if (user.uid !== memberId) throw new Error('NOT_YOUR_MEMBER_RECORD');
  await updateDoc(doc(db, 'rooms', code, 'members', memberId), { mission, activity });
}

function subscribeStoreBonusRequests(code, isTeacher, onChange, onError) {
  const requests = collection(db, 'rooms', code, 'storeRequests');
  const requestQuery = isTeacher
    ? requests
    : query(requests, where('memberUid', '==', requireUser().uid));
  return onSnapshot(requestQuery, (snapshot) => {
    onChange(snapshot.docs.map((request) => ({ ...request.data(), id: request.id })));
  }, onError);
}

async function createStoreRequest(code, memberId, request, activity) {
  const user = requireUser();
  if (user.uid !== memberId) throw new Error('NOT_YOUR_MEMBER_RECORD');
  const memberRef = doc(db, 'rooms', code, 'members', memberId);
  const requestRef = doc(collection(db, 'rooms', code, 'storeRequests'));
  let newBalance = 0;
  await runTransaction(db, async (transaction) => {
    const memberSnapshot = await transaction.get(memberRef);
    if (!memberSnapshot.exists()) throw new Error('MEMBER_NOT_FOUND');
    const currentBalance = Number(memberSnapshot.data().coins) || 0;
    const cost = Number(request.cost) || 0;
    if (currentBalance < cost) throw new Error('INSUFFICIENT_BALANCE');
    newBalance = currentBalance - cost;
    transaction.update(memberRef, {
      coins: newBalance,
      activity: [activity, ...(memberSnapshot.data().activity || [])].slice(0, 25),
      lastStoreRequestId: requestRef.id,
    });
    transaction.set(doc(db, 'rooms', code, 'leaderboard', memberId), {
      uid: memberId,
      nome: memberSnapshot.data().nome || '',
      coins: newBalance,
    }, { merge: true });
    transaction.set(requestRef, {
      ...request,
      memberUid: user.uid,
      studentName: memberSnapshot.data().nome,
      status: 'pendente',
      createdAt: serverTimestamp(),
    });
  });
  return newBalance;
}

async function resolveStoreBonusRequest(code, requestId, memberId, progress, status) {
  requireUser();
  const requestRef = doc(db, 'rooms', code, 'storeRequests', requestId);
  const memberRef = doc(db, 'rooms', code, 'members', memberId);
  await runTransaction(db, async (transaction) => {
    const requestSnapshot = await transaction.get(requestRef);
    if (!requestSnapshot.exists() || requestSnapshot.data().status !== 'pendente') {
      throw new Error('REQUEST_ALREADY_RESOLVED');
    }
    const memberSnapshot = await transaction.get(memberRef);
    if (!memberSnapshot.exists()) throw new Error('MEMBER_NOT_FOUND');
    const member = memberSnapshot.data();
    let leaderboardCoins = Number(member.coins) || 0;
    if (status === 'aplicado' && progress) transaction.update(memberRef, { ...progress, updatedAt: serverTimestamp() });
    if (status === 'rejeitado') {
      const cost = Number(requestSnapshot.data().cost) || 0;
      leaderboardCoins += cost;
      transaction.update(memberRef, {
        coins: leaderboardCoins,
        nota: Number(member.nota) || 0,
        notaHistory: Array.isArray(member.notaHistory) ? member.notaHistory : [],
        categorias: member.categorias || {},
        activity: [{ label: 'Pedido recusado: ' + (requestSnapshot.data().itemName || 'aumento de nota'), amount: cost, pos: true, icon: '↩️', ts: Date.now() }, ...(member.activity || [])].slice(0, 25),
        mission: member.mission || null,
        attendanceHistory: Array.isArray(member.attendanceHistory) ? member.attendanceHistory.slice(0, 400) : [],
        freqMarkedToday: member.freqMarkedToday || null,
        freqMarkedDate: member.freqMarkedDate || null,
        updatedAt: serverTimestamp(),
      });
    }
    if (status === 'aplicado' && progress && Number.isFinite(Number(progress.coins))) leaderboardCoins = Number(progress.coins);
    transaction.set(doc(db, 'rooms', code, 'leaderboard', memberId), {
      uid: memberId,
      nome: String(progress?.nome || member.nome || ''),
      coins: leaderboardCoins,
    }, { merge: true });
    transaction.update(requestRef, { status, decidedAt: Date.now() });
  });
}

async function loadRoomBundle(code) {
  const room = await getRoom(code);
  if (!room) return null;
  const [members, avisos] = await Promise.all([getRoomMembers(code), getRoomAnnouncements(code)]);
  if ((Number(room.leaderboardVersion) || 0) < 5 && members.length > 0) {
    await Promise.all(members.map((member) => {
      const uid = String(member.uid || member.matricula || '');
      if (!uid) return Promise.resolve();
      return setDoc(doc(db, 'rooms', code, 'leaderboard', uid), {
        uid,
        nome: String(member.nome || 'Aluno'),
        coins: Math.max(0, Number(member.coins) || 0),
      }, { merge: true });
    }));
    await updateDoc(doc(db, 'rooms', code), { leaderboardVersion: 5 });
  }
  return {
    ...room,
    students: members,
    avisos,
    isCloud: true,
  };
}

async function loadStudentRoomBundle(code) {
  const user = requireUser();
  const room = await getRoom(code);
  if (!room) return null;
  const [memberSnapshot, avisos, leaderboard] = await Promise.all([
    getDoc(doc(db, 'rooms', code, 'members', user.uid)),
    getRoomAnnouncements(code),
    getRoomLeaderboard(code),
  ]);
  const ownMember = memberSnapshot.exists() ? { ...memberSnapshot.data(), uid: user.uid, isMe: true } : null;
  const students = leaderboard.map((row) => row.uid === user.uid && ownMember ? { ...row, ...ownMember } : row);
  if (ownMember && !students.some((row) => row.uid === user.uid)) {
    students.push({ uid: user.uid, nome: ownMember.nome, coins: ownMember.coins, ...ownMember });
    await setDoc(doc(db, 'rooms', code, 'leaderboard', user.uid), {
      uid: user.uid, nome: String(ownMember.nome || ''), coins: Number(ownMember.coins) || 0,
    }, { merge: true });
  }
  return { ...room, students, avisos, isCloud: true };
}

async function listTeacherRooms() {
  const user = requireUser();
  const roomQuery = query(collection(db, 'rooms'), where('teacherUid', '==', user.uid));
  const snapshot = await getDocs(roomQuery);
  return Promise.all(snapshot.docs.map((room) => loadRoomBundle(room.id)));
}

async function listStudentRooms(roomCodes = []) {
  const uniqueCodes = [...new Set(roomCodes)].filter(Boolean);
  const results = await Promise.all(uniqueCodes.map((code) => loadStudentRoomBundle(code)));
  return results.filter(Boolean);
}

async function createRoom({ code, name, teacherName }) {
  const user = requireUser();
  const roomRef = doc(db, 'rooms', code);
  if ((await getDoc(roomRef)).exists()) throw new Error('ROOM_CODE_TAKEN');
  await setDoc(roomRef, {
    code,
    name,
    teacherName,
    teacherUid: user.uid,
    createdAt: Date.now(),
  });
  return loadRoomBundle(code);
}

async function saveRoomSchedule(code, sessions, exceptions) {
  const user = requireUser();
  const roomRef = doc(db, 'rooms', code);
  const roomSnapshot = await getDoc(roomRef);
  if (!roomSnapshot.exists()) throw new Error('ROOM_NOT_FOUND');
  if (roomSnapshot.data().teacherUid !== user.uid) throw new Error('ROOM_NOT_OWNED');

  const cleanSessions = (sessions || []).map((item) => {
    const startTime = String(item.startTime || '');
    const [startHour, startMinute] = startTime.split(':').map(Number);
    return { weekday: Number(item.weekday), startTime, startHour, startMinute };
  });
  const cleanExceptions = (exceptions || []).map((item) => {
    const [year, month, day] = String(item.date || '').split('-').map(Number);
    const base = { date: String(item.date || ''), year, month, day, type: String(item.type || '') };
    if (item.type !== 'aula-extra') return base;
    const startTime = String(item.startTime || '');
    const [startHour, startMinute] = startTime.split(':').map(Number);
    const weekday = new Date(year, month - 1, day).getDay();
    return { ...base, startTime, startHour, startMinute, weekday };
  });
  const validTime = (value) => /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
  if (cleanSessions.some((item) => !Number.isInteger(item.weekday) || item.weekday < 0 || item.weekday > 6 || !validTime(item.startTime))) {
    throw new Error('INVALID_ROOM_SCHEDULE');
  }
  if (cleanExceptions.some((item) => !/^\d{4}-\d{2}-\d{2}$/.test(item.date)
    || !['sem-aula', 'aula-extra'].includes(item.type)
    || (item.type === 'aula-extra' && !validTime(item.startTime)))) {
    throw new Error('INVALID_ROOM_SCHEDULE');
  }
  await updateDoc(roomRef, {
    classSchedule: cleanSessions,
    classScheduleExceptions: cleanExceptions,
    classTimezoneOffsetMinutes: new Date().getTimezoneOffset(),
    classNoLessonDates: cleanExceptions.filter((item) => item.type === 'sem-aula')
      .map((item) => item.year * 10000 + item.month * 100 + item.day),
    classExtraSessions: cleanExceptions.filter((item) => item.type === 'aula-extra')
      .map((item) => ({ dateOrdinal: item.year * 10000 + item.month * 100 + item.day, weekday: item.weekday, startTime: item.startTime, startHour: item.startHour, startMinute: item.startMinute })),
  });
}

function subscribeRoomSchedule(code, onChange, onError) {
  return onSnapshot(doc(db, 'rooms', code), (snapshot) => {
    if (!snapshot.exists()) return;
    const data = snapshot.data();
    onChange({
      classSchedule: data.classSchedule || [],
      classScheduleExceptions: data.classScheduleExceptions || [],
      classTimezoneOffsetMinutes: data.classTimezoneOffsetMinutes,
      classNoLessonDates: data.classNoLessonDates || [],
      classExtraSessions: data.classExtraSessions || [],
    });
  }, onError);
}

async function submitAbsenceRequest(code, requestData) {
  const user = requireUser();
  if (Number(requestData.classStartsAt) <= Date.now()) throw new Error('ABSENCE_REQUEST_TOO_LATE');
  const [profile, memberSnapshot, roomSnapshot] = await Promise.all([
    getDoc(doc(db, 'users', user.uid)),
    getDoc(doc(db, 'rooms', code, 'members', user.uid)),
    getDoc(doc(db, 'rooms', code)),
  ]);
  if (!profile.exists() || profile.data().role !== 'aluno' || !memberSnapshot.exists() || !roomSnapshot.exists()) {
    throw new Error('ABSENCE_REQUEST_NOT_ALLOWED');
  }
  const data = {
    studentUid: user.uid,
    studentName: memberSnapshot.data().nome || user.displayName || 'Aluno',
    studentEmail: user.email || profile.data().email || '',
    year: Number(requestData.year),
    month: Number(requestData.month),
    day: Number(requestData.day),
    dateOrdinal: Number(requestData.year) * 10000 + Number(requestData.month) * 100 + Number(requestData.day),
    weekday: Number(requestData.weekday),
    startTime: String(requestData.startTime || ''),
    startHour: Number(requestData.startHour),
    startMinute: Number(requestData.startMinute),
    classStartsAt: Timestamp.fromMillis(Number(requestData.classStartsAt)),
    reason: String(requestData.reason || ''),
    ...(requestData.reason === 'outro' ? { otherReason: String(requestData.otherReason || '').trim() } : {}),
    status: 'pendente',
    createdAt: serverTimestamp(),
  };
  const requestRef = await addDoc(collection(db, 'rooms', code, 'absenceRequests'), data);
  return { id: requestRef.id, ...data, createdAt: Date.now() };
}

function subscribeAbsenceRequests(code, studentUid, onChange, onError) {
  const requests = collection(db, 'rooms', code, 'absenceRequests');
  const target = studentUid ? query(requests, where('studentUid', '==', studentUid)) : requests;
  return onSnapshot(target, (snapshot) => {
    onChange(snapshot.docs.map((item) => ({ ...item.data(), id: item.id })));
  }, onError);
}

async function resolveAbsenceRequest(code, requestId, status) {
  requireUser();
  if (!['aprovado', 'rejeitado'].includes(status)) throw new Error('INVALID_ABSENCE_REQUEST_STATUS');
  const requestRef = doc(db, 'rooms', code, 'absenceRequests', requestId);
  await runTransaction(db, async (transaction) => {
    const requestSnapshot = await transaction.get(requestRef);
    if (!requestSnapshot.exists() || requestSnapshot.data().status !== 'pendente') {
      throw new Error('REQUEST_ALREADY_RESOLVED');
    }
    const request = requestSnapshot.data();
    const dateKey = `${request.year}-${String(request.month).padStart(2,'0')}-${String(request.day).padStart(2,'0')}`;
    let memberSnapshot = null;
    let memberRef = null;
    let member = null;
    let missedRecord = null;
    if (status === 'aprovado') {
      memberRef = doc(db, 'rooms', code, 'members', request.studentUid);
      memberSnapshot = await transaction.get(memberRef);
      if (!memberSnapshot.exists()) throw new Error('MEMBER_NOT_FOUND');
      member = memberSnapshot.data();
      missedRecord = (member.attendanceHistory || []).find(record=>record.dateKey === dateKey && record.status === 'falta');
    }
    if (missedRecord) {
      const refund = Math.max(0,Math.min(2,Number(missedRecord.penaltyCoins)||0));
      const history = (member.attendanceHistory || []).map(record=>record === missedRecord
        ? {...record,status:'justificada'}
        : record);
      const activity = [{
        label:'Falta justificada',
        amount:refund,
        pos:true,
        icon:'↩️',
        ts:Date.now(),
      },...(member.activity || [])].slice(0,25);
      const categories = {...(member.categorias || {})};
      categories.frequencia = (Number(categories.frequencia)||0) + 2;
      transaction.update(memberRef,{
        coins:(Number(member.coins)||0) + refund,
        nota:Number(member.nota)||0,
        notaHistory:Array.isArray(member.notaHistory) ? member.notaHistory : [],
        categorias:categories,
        activity,
        mission:member.mission || null,
        missionEligibleNoteIds:Array.isArray(member.missionEligibleNoteIds) ? member.missionEligibleNoteIds : [],
        attendanceHistory:history.slice(0,400),
        freqMarkedToday:member.freqMarkedDate === dateKey ? null : (member.freqMarkedToday || null),
        freqMarkedDate:member.freqMarkedDate === dateKey ? null : (member.freqMarkedDate || null),
        updatedAt:serverTimestamp(),
      });
      transaction.set(doc(db, 'rooms', code, 'leaderboard', request.studentUid), {
        uid: request.studentUid,
        nome: member.nome || '',
        coins: (Number(member.coins) || 0) + refund,
      }, { merge: true });
    }
    transaction.update(requestRef, {
      status,
      decidedAt: serverTimestamp(),
    });
  });
}

async function joinRoom(code, name) {
  const user = requireUser();
  const room = await getRoom(code);
  if (!room) return null;

  const memberRef = doc(db, 'rooms', code, 'members', user.uid);
  const memberSnapshot = await getDoc(memberRef);
  if (!memberSnapshot.exists()) {
    await setDoc(memberRef, {
      uid: user.uid,
      nome: name || user.displayName || 'Aluno',
      matricula: user.uid,
      coins: 0,
      nota: 0,
      notaHistory: [],
      categorias: { participacao: 0, atividades: 0, comportamento: 0, fardamento: 0, frequencia: 0 },
      attendanceHistory: [],
      missionEligibleNoteIds: [],
      freqMarkedToday: null,
      freqMarkedDate: null,
      activity: [],
      avisosSeen: {},
      joinedAt: Date.now(),
    });
  }
  await setDoc(doc(db, 'users', user.uid), { roomCodes: arrayUnion(code) }, { merge: true });
  return loadStudentRoomBundle(code);
}

async function leaveRoom(code) {
  const user = requireUser();
  const memberRef = doc(db, 'rooms', code, 'members', user.uid);
  const userRef = doc(db, 'users', user.uid);
  const [memberSnapshot, storeRequests, absenceRequests, announcements] = await Promise.all([
    getDoc(memberRef),
    getDocs(query(collection(db, 'rooms', code, 'storeRequests'), where('memberUid', '==', user.uid))),
    getDocs(query(collection(db, 'rooms', code, 'absenceRequests'), where('studentUid', '==', user.uid))),
    getDocs(collection(db, 'rooms', code, 'announcements')),
  ]);

  const commentsByUser = await Promise.all(announcements.docs.map((announcement) => getDocs(query(
    collection(db, 'rooms', code, 'announcements', announcement.id, 'comments'),
    where('autorUid', '==', user.uid),
  ))));

  const accessBatch = writeBatch(db);
  if (memberSnapshot.exists()) accessBatch.delete(memberRef);
  accessBatch.delete(doc(db, 'rooms', code, 'leaderboard', user.uid));
  accessBatch.update(userRef, { roomCodes: arrayRemove(code) });
  await accessBatch.commit();

  const refsToDelete = [
    ...storeRequests.docs.map((item) => item.ref),
    ...absenceRequests.docs.map((item) => item.ref),
    ...commentsByUser.flatMap((snapshot) => snapshot.docs.map((item) => item.ref)),
  ];
  for (let offset = 0; offset < refsToDelete.length; offset += 450) {
    const batch = writeBatch(db);
    refsToDelete.slice(offset, offset + 450).forEach((ref) => batch.delete(ref));
    await batch.commit();
  }
}

async function deleteRoom(code) {
  const user = requireUser();
  const roomRef = doc(db, 'rooms', code);
  const room = await getDoc(roomRef);
  if (!room.exists()) return;
  if (room.data().teacherUid !== user.uid) throw new Error('ROOM_NOT_OWNED');
  const members = await getDocs(collection(db, 'rooms', code, 'members'));
  await Promise.all(members.docs.map((member) => deleteDoc(member.ref)));
  const leaderboard = await getDocs(collection(db, 'rooms', code, 'leaderboard'));
  await Promise.all(leaderboard.docs.map((item) => deleteDoc(item.ref)));
  const storeRequests = await getDocs(collection(db, 'rooms', code, 'storeRequests'));
  await Promise.all(storeRequests.docs.map((request) => deleteDoc(request.ref)));
  const absenceRequests = await getDocs(collection(db, 'rooms', code, 'absenceRequests'));
  await Promise.all(absenceRequests.docs.map((request) => deleteDoc(request.ref)));
  const announcements = await getDocs(collection(db, 'rooms', code, 'announcements'));
  await Promise.all(announcements.docs.map(async (announcement) => {
    const comments = await getDocs(collection(db, 'rooms', code, 'announcements', announcement.id, 'comments'));
    await Promise.all(comments.docs.map((comment) => deleteDoc(comment.ref)));
    await deleteDoc(announcement.ref);
  }));
  await deleteDoc(roomRef);
}

window.molbankFirebase = {
  app,
  auth,
  db,
  createAccount,
  signIn,
  signOut: () => signOut(auth),
  sendPasswordReset,
  reauthenticateAccount,
  changeAccountPassword,
  deleteAccount,
  updateAccountName,
  onAuthStateChanged: (callback) => onAuthStateChanged(auth, callback),
  getProfile: async (uid) => {
    const snapshot = await getDoc(doc(db, 'users', uid));
    return snapshot.exists() ? snapshot.data() : null;
  },
  getRoom,
  getRoomMembers,
  subscribeRoomMembers,
  subscribeRoomMember,
  subscribeRoomLeaderboard,
  updateMemberProgress,
  updateMemberAvisosSeen,
  updateMemberActivitySeenAt,
  updateRoomTeacherAlertsSeen,
  updateRoomTeacherNotifRead,
  clearRoomTeacherNotifHistory,
  getRoomAnnouncements,
  saveRoomAnnouncement,
  deleteRoomAnnouncement,
  subscribeRoomAnnouncements,
  subscribeAnnouncementComments,
  createAnnouncementComment,
  deleteAnnouncementComment,
  requestMemberMission,
  subscribeStoreBonusRequests,
  createStoreRequest,
  resolveStoreBonusRequest,
  loadRoomBundle,
  listTeacherRooms,
  listStudentRooms,
  createRoom,
  leaveRoom,
  saveRoomSchedule,
  subscribeRoomSchedule,
  submitAbsenceRequest,
  subscribeAbsenceRequests,
  resolveAbsenceRequest,
  joinRoom,
  deleteRoom,
};

window.molbankFirebaseReady = true;
window.dispatchEvent(new Event('molbank-firebase-ready'));
