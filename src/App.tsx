import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  type Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import {
  AlertCircle,
  ArrowRightLeft,
  CalendarClock,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  LogIn,
  LogOut,
  PackagePlus,
  Search,
  Trash2,
} from 'lucide-react';
import { auth, db, googleProvider } from './firebase';
import { handleFirestoreError, OperationType } from './firestoreErrors';
import { ErrorBoundary } from './components/ErrorBoundary';

type LostItemStatus = '보관중' | '반환 완료';

interface LostItemRecord {
  id: string;
  itemName: string;
  category: string;
  foundLocation: string;
  status: LostItemStatus;
  ownerId: string;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

interface StorageCalcResult {
  foundDate: string;
  baseDate: string;
  retentionDays: number;
  elapsedDays: number;
  remainingDays: number;
  isTransferTarget: boolean;
}

const ITEM_NAME_MAX = 120;
const CATEGORY_MAX = 60;
const LOCATION_MAX = 160;

function formatTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatOffsetIso(daysOffset: number): string {
  const now = new Date();
  now.setDate(now.getDate() + daysOffset);
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function parseUtcMidnightMs(isoDate: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return null;
  const [y, m, d] = isoDate.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

function formatTimestamp(ts: Timestamp | null): string {
  if (!ts || typeof ts.toDate !== 'function') return '방금 전';
  const date = ts.toDate();
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${y}-${m}-${d} ${hh}:${mm}`;
}

function LostAndFoundWorkspace() {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  // Lost item form state
  const [itemName, setItemName] = useState('');
  const [category, setCategory] = useState('');
  const [foundLocation, setFoundLocation] = useState('');
  const [submittingItem, setSubmittingItem] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const itemNameInputRef = useRef<HTMLInputElement>(null);

  // Firestore list state
  const [items, setItems] = useState<LostItemRecord[]>([]);
  const [loadingItems, setLoadingItems] = useState(false);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<'전체' | LostItemStatus>('전체');
  const [searchTerm, setSearchTerm] = useState('');

  // Storage period calculator state
  const [foundDate, setFoundDate] = useState<string>(() => formatOffsetIso(-10));
  const [baseDate, setBaseDate] = useState<string>(() => formatTodayIso());
  const [retentionDaysInput, setRetentionDaysInput] = useState<string>('14');
  const [calcError, setCalcError] = useState<string | null>(null);
  const [calcResult, setCalcResult] = useState<StorageCalcResult | null>(() => {
    const f = formatOffsetIso(-10);
    const b = formatTodayIso();
    const fMs = parseUtcMidnightMs(f);
    const bMs = parseUtcMidnightMs(b);
    if (fMs !== null && bMs !== null) {
      const elapsed = Math.floor((bMs - fMs) / 86_400_000);
      return {
        foundDate: f,
        baseDate: b,
        retentionDays: 14,
        elapsedDays: elapsed,
        remainingDays: 14 - elapsed,
        isTransferTarget: elapsed >= 14,
      };
    }
    return null;
  });

  // Single HTML export state
  const [exportBusy, setExportBusy] = useState(false);
  const [copiedHtml, setCopiedHtml] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      setAuthReady(true);
      if (!currentUser) {
        setItems([]);
      }
    });
    return unsubscribe;
  }, []);

  const uid = user?.uid ?? null;

  useEffect(() => {
    if (!authReady || !uid) {
      setLoadingItems(false);
      return;
    }

    setLoadingItems(true);
    const path = 'lostItems';
    const q = query(
      collection(db, path),
      where('ownerId', '==', uid),
      limit(100)
    );

    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        const nextItems: LostItemRecord[] = snapshot.docs.map((docSnap) => {
          const data = docSnap.data();
          return {
            id: docSnap.id,
            itemName: String(data.itemName ?? ''),
            category: String(data.category ?? ''),
            foundLocation: String(data.foundLocation ?? ''),
            status: data.status === '반환 완료' ? '반환 완료' : '보관중',
            ownerId: String(data.ownerId ?? ''),
            createdAt: (data.createdAt as Timestamp | null) ?? null,
            updatedAt: (data.updatedAt as Timestamp | null) ?? null,
          };
        });

        nextItems.sort((a, b) => {
          const aMs = a.createdAt?.toMillis() ?? Date.now();
          const bMs = b.createdAt?.toMillis() ?? Date.now();
          return bMs - aMs;
        });

        setItems(nextItems);
        setLoadingItems(false);
      },
      (error) => {
        setLoadingItems(false);
        handleFirestoreError(error, OperationType.LIST, path);
      }
    );

    return unsubscribe;
  }, [authReady, uid]);

  const handleSignIn = async () => {
    setAuthError(null);
    setAuthBusy(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (error) {
      setAuthError(
        error instanceof Error
          ? `로그인에 실패했습니다: ${error.message}`
          : '로그인 중 오류가 발생했습니다.'
      );
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSignOut = async () => {
    setAuthError(null);
    setAuthBusy(true);
    try {
      await signOut(auth);
    } catch (error) {
      setAuthError(
        error instanceof Error
          ? `로그아웃에 실패했습니다: ${error.message}`
          : '로그아웃 중 오류가 발생했습니다.'
      );
    } finally {
      setAuthBusy(false);
    }
  };

  const handleRegisterItem = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!user) {
      setFormError('Firestore에 저장하려면 먼저 Google 계정으로 로그인해 주세요.');
      return;
    }

    const trimmedName = itemName.trim().slice(0, ITEM_NAME_MAX);
    const trimmedCategory = category.trim().slice(0, CATEGORY_MAX);
    const trimmedLocation = foundLocation.trim().slice(0, LOCATION_MAX);

    if (!trimmedName || !trimmedCategory || !trimmedLocation) {
      setFormError('물품명, 분류, 발견 장소를 모두 입력해 주세요.');
      return;
    }

    setSubmittingItem(true);
    const path = 'lostItems';
    try {
      await addDoc(collection(db, path), {
        itemName: trimmedName,
        category: trimmedCategory,
        foundLocation: trimmedLocation,
        status: '보관중',
        ownerId: user.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setItemName('');
      setCategory('');
      setFoundLocation('');
      itemNameInputRef.current?.focus();
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path);
    } finally {
      setSubmittingItem(false);
    }
  };

  const handleMarkReturned = async (item: LostItemRecord) => {
    if (!user || item.status === '반환 완료') return;
    setUpdatingId(item.id);
    const path = `lostItems/${item.id}`;
    try {
      await updateDoc(doc(db, 'lostItems', item.id), {
        status: '반환 완료',
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    } finally {
      setUpdatingId(null);
    }
  };

  const handleDeleteItem = async (itemId: string) => {
    if (!user) return;
    setDeletingId(itemId);
    const path = `lostItems/${itemId}`;
    try {
      await deleteDoc(doc(db, 'lostItems', itemId));
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, path);
    } finally {
      setDeletingId(null);
    }
  };

  const handleCalculatePeriod = (e: React.FormEvent) => {
    e.preventDefault();
    setCalcError(null);

    const foundMs = parseUtcMidnightMs(foundDate);
    const baseMs = parseUtcMidnightMs(baseDate);
    const retentionDays = Number(retentionDaysInput);

    if (foundMs === null || baseMs === null) {
      setCalcError('습득일과 기준일을 정확히 선택해 주세요.');
      return;
    }

    if (!Number.isFinite(retentionDays) || !Number.isInteger(retentionDays) || retentionDays < 0) {
      setCalcError('보관 기한(일)은 0 이상의 정수로 입력해 주세요.');
      return;
    }

    const elapsedDays = Math.floor((baseMs - foundMs) / 86_400_000);
    if (elapsedDays < 0) {
      setCalcError('기준일은 습득일보다 같거나 이후 날짜여야 합니다.');
      return;
    }

    const isTransferTarget = elapsedDays >= retentionDays;
    const remainingDays = retentionDays - elapsedDays;

    setCalcResult({
      foundDate,
      baseDate,
      retentionDays,
      elapsedDays,
      remainingDays,
      isTransferTarget,
    });
  };

  const fetchStandaloneHtml = async (): Promise<string> => {
    const response = await fetch('/lost-and-found-single.html', { cache: 'no-store' });
    if (!response.ok) {
      throw new Error(`HTML 파일을 불러오지 못했습니다 (${response.status})`);
    }
    return response.text();
  };

  const handleDownloadStandaloneHtml = async () => {
    setExportError(null);
    setExportBusy(true);
    try {
      const html = await fetchStandaloneHtml();
      const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'index.html';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch (error) {
      setExportError(
        error instanceof Error ? error.message : '단일 HTML 다운로드에 실패했습니다.'
      );
    } finally {
      setExportBusy(false);
    }
  };

  const handleCopyStandaloneHtml = async () => {
    setExportError(null);
    setExportBusy(true);
    try {
      const html = await fetchStandaloneHtml();
      await navigator.clipboard.writeText(html);
      setCopiedHtml(true);
      window.setTimeout(() => setCopiedHtml(false), 2500);
    } catch (error) {
      setExportError(
        error instanceof Error ? error.message : 'HTML 코드 복사에 실패했습니다.'
      );
    } finally {
      setExportBusy(false);
    }
  };

  const filteredItems = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return items.filter((item) => {
      if (statusFilter !== '전체' && item.status !== statusFilter) return false;
      if (!q) return true;
      return (
        item.itemName.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q) ||
        item.foundLocation.toLowerCase().includes(q)
      );
    });
  }, [items, statusFilter, searchTerm]);

  const counts = useMemo(() => {
    const total = items.length;
    const inCustody = items.filter((i) => i.status === '보관중').length;
    const returned = total - inCustody;
    return { total, inCustody, returned };
  }, [items]);

  return (
    <div id="top" className="min-h-screen bg-slate-50 text-slate-900">
      {/* Top Bar Contract: 3 zones separated by gap-8 */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur border-b border-slate-200">
        <div className="max-w-[1200px] mx-auto px-6 h-16 flex items-center justify-between gap-8">
          <a
            href="#top"
            className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            분실물 보관 대장
          </a>

          <nav
            aria-label="주요 섹션 이동"
            className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600"
          >
            <a
              href="#ledger"
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              등록 및 목록
            </a>
            <a
              href="#calculator"
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              보관 기한 계산
            </a>
            <a
              href="#deploy"
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              GitHub Pages 배포
            </a>
          </nav>

          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={handleDownloadStandaloneHtml}
              disabled={exportBusy}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5 shrink-0" />
              <span>단일 HTML 다운로드</span>
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-[1200px] mx-auto px-6 py-8 space-y-8">
        {/* Hero / Page Intro & KPI Summary Strip */}
        <section className="space-y-6">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
            <div className="space-y-1.5 max-w-2xl">
              <h1 className="text-2xl md:text-3xl font-bold tracking-tight text-slate-900 [text-wrap:balance]">
                분실물 등록·반환 관리 및 보관 기한 계산
              </h1>
              <p className="text-sm text-slate-600 leading-relaxed">
                습득한 분실물을 Firebase Firestore에 실시간 기록하고, 기준일 대비 경과일을 계산해 이관 대상을 판별합니다.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-4 bg-white border border-slate-200 rounded-xl divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
            <div className="p-4">
              <div className="text-xs font-medium text-slate-500">전체 등록 물품</div>
              <div className="mt-1 text-2xl font-bold text-slate-900 font-mono tabular-nums">
                {counts.total}
                <span className="ml-1 text-xs font-sans font-normal text-slate-500">건</span>
              </div>
            </div>
            <div className="p-4">
              <div className="text-xs font-medium text-slate-500">보관중</div>
              <div className="mt-1 text-2xl font-bold text-amber-700 font-mono tabular-nums">
                {counts.inCustody}
                <span className="ml-1 text-xs font-sans font-normal text-slate-500">건</span>
              </div>
            </div>
            <div className="p-4">
              <div className="text-xs font-medium text-slate-500">반환 완료</div>
              <div className="mt-1 text-2xl font-bold text-emerald-700 font-mono tabular-nums">
                {counts.returned}
                <span className="ml-1 text-xs font-sans font-normal text-slate-500">건</span>
              </div>
            </div>
            <div className="p-4">
              <div className="text-xs font-medium text-slate-500">최근 기한 판정</div>
              <div className="mt-1 text-2xl font-bold font-mono tabular-nums">
                {calcResult ? (
                  calcResult.isTransferTarget ? (
                    <span className="text-red-700">이관 대상</span>
                  ) : (
                    <span className="text-emerald-700">
                      {calcResult.remainingDays}
                      <span className="ml-1 text-xs font-sans font-medium text-slate-600">일 남음</span>
                    </span>
                  )
                ) : (
                  <span className="text-slate-400">—</span>
                )}
              </div>
            </div>
          </div>
        </section>

        {/* Main 2-Column Workspace */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          {/* Left Column: Registration & Firestore Lost Items List */}
          <section
            id="ledger"
            className="lg:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden"
          >
            {/* Section Header + Contextual Auth */}
            <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
              <div>
                <h2 className="text-base font-semibold text-slate-900">분실물 등록 및 보관 목록</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  등록 시 기본 상태는 보관중이며, 반환 완료 버튼으로 상태를 전환합니다.
                </p>
              </div>

              <div className="flex items-center gap-3">
                {!authReady ? (
                  <div className="h-9 w-28 bg-slate-100 rounded-lg animate-pulse" />
                ) : user ? (
                  <div className="flex items-center gap-3">
                    <span className="text-xs text-slate-600 truncate max-w-[180px]">
                      {user.displayName || user.email}
                    </span>
                    <button
                      type="button"
                      onClick={handleSignOut}
                      disabled={authBusy}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 rounded-lg hover:bg-slate-200 transition-colors whitespace-nowrap shrink-0"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                      <span>로그아웃</span>
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={handleSignIn}
                    disabled={authBusy}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
                  >
                    <LogIn className="w-3.5 h-3.5" />
                    <span>Google 로그인</span>
                  </button>
                )}
              </div>
            </div>

            {authError && (
              <div className="mx-6 mt-4 p-3 bg-red-50 border border-red-200 rounded-lg flex items-start gap-2 text-xs text-red-700">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{authError}</span>
              </div>
            )}

            {/* 3 Inputs + 등록하기 Form */}
            <form onSubmit={handleRegisterItem} className="p-6 border-b border-slate-200 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="space-y-1.5">
                  <label htmlFor="item-name" className="block text-xs font-medium text-slate-700">
                    물품명
                  </label>
                  <input
                    ref={itemNameInputRef}
                    id="item-name"
                    type="text"
                    value={itemName}
                    onChange={(e) => setItemName(e.target.value)}
                    maxLength={ITEM_NAME_MAX}
                    placeholder="예: 검정색 가죽 지갑"
                    className="w-full h-10 px-3 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                    required
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="item-category" className="block text-xs font-medium text-slate-700">
                    분류
                  </label>
                  <input
                    id="item-category"
                    type="text"
                    list="category-options"
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    maxLength={CATEGORY_MAX}
                    placeholder="예: 지갑/카드"
                    className="w-full h-10 px-3 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                    required
                  />
                  <datalist id="category-options">
                    <option value="지갑/카드" />
                    <option value="전자기기" />
                    <option value="가방/의류" />
                    <option value="열쇠/신분증" />
                    <option value="우산/소품" />
                  </datalist>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="item-location" className="block text-xs font-medium text-slate-700">
                    발견 장소
                  </label>
                  <input
                    id="item-location"
                    type="text"
                    value={foundLocation}
                    onChange={(e) => setFoundLocation(e.target.value)}
                    maxLength={LOCATION_MAX}
                    placeholder="예: 본관 1층 로비"
                    className="w-full h-10 px-3 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                    required
                  />
                </div>
              </div>

              {formError && (
                <div className="p-3 bg-red-50 border border-red-200 rounded-lg flex items-start gap-2 text-xs text-red-700">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{formError}</span>
                </div>
              )}

              <div className="flex items-center justify-between gap-4 pt-1">
                <span className="text-xs text-slate-500">
                  {user
                    ? '등록 즉시 Firestore에 보관중 상태로 저장됩니다.'
                    : '등록 및 목록 조회를 위해 Google 로그인이 필요합니다.'}
                </span>
                <button
                  type="submit"
                  disabled={submittingItem}
                  className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
                >
                  <PackagePlus className="w-4 h-4" />
                  <span>{submittingItem ? '저장 중...' : '등록하기'}</span>
                </button>
              </div>
            </form>

            {/* Filter & Search Toolbar */}
            <div className="px-6 py-3 bg-slate-50/70 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
                {(['전체', '보관중', '반환 완료'] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setStatusFilter(tab)}
                    className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                      statusFilter === tab
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {tab}
                  </button>
                ))}
              </div>

              <div className="relative flex-1 min-w-[180px] max-w-xs">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="물품명, 분류, 장소 검색"
                  aria-label="분실물 목록 검색"
                  className="w-full h-9 pl-8 pr-3 text-xs bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                />
              </div>
            </div>

            {/* List Body */}
            <div className="divide-y divide-slate-200">
              {!authReady || loadingItems ? (
                <div className="p-6 space-y-3">
                  {[0, 1, 2].map((idx) => (
                    <div key={idx} className="h-12 bg-slate-100 rounded-lg animate-pulse" />
                  ))}
                </div>
              ) : !user ? (
                <div className="px-6 py-12 text-center space-y-3">
                  <p className="text-sm font-medium text-slate-900">
                    Google 로그인 후 분실물 대장을 이용할 수 있습니다
                  </p>
                  <p className="text-xs text-slate-500 max-w-sm mx-auto leading-relaxed">
                    등록한 분실물 데이터는 본인 계정에 귀속되어 Firestore에 안전하게 보관됩니다.
                  </p>
                  <button
                    type="button"
                    onClick={handleSignIn}
                    disabled={authBusy}
                    className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors"
                  >
                    <LogIn className="w-3.5 h-3.5" />
                    <span>Google 계정으로 시작하기</span>
                  </button>
                </div>
              ) : filteredItems.length === 0 ? (
                <div className="px-6 py-12 text-center space-y-2">
                  <p className="text-sm font-medium text-slate-900">
                    {items.length === 0
                      ? '등록된 분실물이 아직 없습니다'
                      : '조건에 일치하는 분실물이 없습니다'}
                  </p>
                  <p className="text-xs text-slate-500">
                    {items.length === 0
                      ? '상단 입력칸에 물품명, 분류, 발견 장소를 입력하고 등록하기를 눌러보세요.'
                      : '필터 또는 검색어를 변경해 보세요.'}
                  </p>
                  {items.length === 0 && (
                    <button
                      type="button"
                      onClick={() => itemNameInputRef.current?.focus()}
                      className="mt-2 inline-flex items-center px-3.5 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 rounded-lg hover:bg-blue-100 transition-colors"
                    >
                      첫 분실물 입력하기
                    </button>
                  )}
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 text-xs font-medium text-slate-500 bg-slate-50/50">
                        <th className="py-2.5 pl-6 pr-3">물품 정보</th>
                        <th className="py-2.5 px-3 whitespace-nowrap">상태</th>
                        <th className="py-2.5 pl-3 pr-6 text-right whitespace-nowrap">관리</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 text-sm">
                      {filteredItems.map((item) => {
                        const isReturned = item.status === '반환 완료';
                        return (
                          <tr key={item.id} className="hover:bg-slate-50/70 transition-colors">
                            <td className="py-3 pl-6 pr-3">
                              <div className="font-medium text-slate-900">{item.itemName}</div>
                              <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
                                <span>{item.category}</span>
                                <span aria-hidden="true">·</span>
                                <span>{item.foundLocation}</span>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono tabular-nums">
                                  {formatTimestamp(item.createdAt)}
                                </span>
                              </div>
                            </td>
                            <td className="py-3 px-3 whitespace-nowrap">
                              {isReturned ? (
                                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
                                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                                  <span>반환 완료</span>
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700">
                                  <Clock className="w-3.5 h-3.5 shrink-0" />
                                  <span>보관중</span>
                                </span>
                              )}
                            </td>
                            <td className="py-3 pl-3 pr-6 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-2">
                                {isReturned ? (
                                  <span className="text-xs text-slate-400 px-2.5 py-1">처리 완료</span>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => handleMarkReturned(item)}
                                    disabled={updatingId === item.id}
                                    className="px-3 py-1.5 text-xs font-semibold text-slate-900 bg-white border border-slate-300 rounded-lg hover:bg-slate-100 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                                  >
                                    {updatingId === item.id ? '변경 중...' : '반환 완료'}
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => handleDeleteItem(item.id)}
                                  disabled={deletingId === item.id}
                                  title="기록 삭제"
                                  aria-label={`${item.itemName} 삭제`}
                                  className="p-1.5 text-slate-400 hover:text-red-700 rounded-md hover:bg-red-50 disabled:opacity-50 transition-colors"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </section>

          {/* Right Column: Storage Period Calculator */}
          <section
            id="calculator"
            className="lg:col-span-5 bg-white border border-slate-200 rounded-xl overflow-hidden"
          >
            <div className="px-6 py-4 border-b border-slate-200">
              <div className="flex items-center gap-2">
                <CalendarClock className="w-4 h-4 text-blue-700 shrink-0" />
                <h2 className="text-base font-semibold text-slate-900">보관 기한 및 이관 계산기</h2>
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                경과일(기준일 − 습득일)과 보관 기한을 비교해 이관 대상 여부를 판별합니다.
              </p>
            </div>

            <form onSubmit={handleCalculatePeriod} className="p-6 space-y-4">
              <div className="space-y-1.5">
                <label htmlFor="calc-found-date" className="block text-xs font-medium text-slate-700">
                  습득일
                </label>
                <input
                  id="calc-found-date"
                  type="date"
                  value={foundDate}
                  onChange={(e) => setFoundDate(e.target.value)}
                  className="w-full h-10 px-3 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  required
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="calc-base-date" className="block text-xs font-medium text-slate-700">
                  기준일
                </label>
                <input
                  id="calc-base-date"
                  type="date"
                  value={baseDate}
                  onChange={(e) => setBaseDate(e.target.value)}
                  className="w-full h-10 px-3 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  required
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="calc-retention-days"
                  className="block text-xs font-medium text-slate-700"
                >
                  보관 기한(일)
                </label>
                <input
                  id="calc-retention-days"
                  type="number"
                  min={0}
                  step={1}
                  value={retentionDaysInput}
                  onChange={(e) => setRetentionDaysInput(e.target.value)}
                  placeholder="예: 14"
                  className="w-full h-10 px-3 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  required
                />
              </div>

              {calcError && (
                <div className="p-3 bg-red-50 border border-red-200 rounded-lg flex items-start gap-2 text-xs text-red-700">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{calcError}</span>
                </div>
              )}

              <button
                type="submit"
                className="w-full h-10 inline-flex items-center justify-center gap-2 px-4 text-sm font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors"
              >
                <ArrowRightLeft className="w-4 h-4" />
                <span>계산하기</span>
              </button>
            </form>

            {calcResult && (
              <div className="px-6 pb-6 pt-2 border-t border-slate-200 bg-slate-50/60 space-y-4">
                <div className="pt-3 flex items-baseline justify-between">
                  <span className="text-xs font-medium text-slate-500">판정 결과</span>
                  {calcResult.isTransferTarget ? (
                    <span className="inline-flex items-center gap-1.5 text-sm font-bold text-red-700">
                      <AlertCircle className="w-4 h-4 shrink-0" />
                      <span>이관 대상</span>
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-sm font-bold text-emerald-700">
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                      <span>보관 중</span>
                    </span>
                  )}
                </div>

                <dl className="grid grid-cols-2 gap-4 pt-3 border-t border-slate-200 text-xs">
                  <div>
                    <dt className="text-slate-500">경과일 (기준일 − 습득일)</dt>
                    <dd className="mt-1 text-lg font-bold text-slate-900 font-mono tabular-nums">
                      {calcResult.elapsedDays}일
                    </dd>
                  </div>

                  {calcResult.isTransferTarget ? (
                    <div>
                      <dt className="text-slate-500">보관 기한 초과</dt>
                      <dd className="mt-1 text-lg font-bold text-red-700 font-mono tabular-nums">
                        +{calcResult.elapsedDays - calcResult.retentionDays}일
                      </dd>
                    </div>
                  ) : (
                    <div>
                      <dt className="text-slate-500">남은 일수 (기한 − 경과일)</dt>
                      <dd className="mt-1 text-lg font-bold text-emerald-700 font-mono tabular-nums">
                        {calcResult.remainingDays}일
                      </dd>
                    </div>
                  )}
                </dl>

                <p className="text-xs text-slate-600 leading-relaxed pt-2 border-t border-slate-200">
                  {calcResult.isTransferTarget
                    ? `경과일(${calcResult.elapsedDays}일)이 보관 기한(${calcResult.retentionDays}일) 이상이므로 이관 대상입니다.`
                    : `보관 중 상태이며, 보관 기한(${calcResult.retentionDays}일)까지 남은 일수는 ${calcResult.remainingDays}일입니다.`}
                </p>
              </div>
            )}
          </section>
        </div>

        {/* GitHub Pages Single HTML Export & Deployment Guide */}
        <section id="deploy" className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="space-y-1">
              <h2 className="text-base font-semibold text-slate-900">
                GitHub Pages 단일 HTML 배포용 파일
              </h2>
              <p className="text-xs text-slate-600 leading-relaxed">
                빌드 과정 없이 GitHub 저장소에 <code className="font-mono text-slate-800">index.html</code> 한 파일만 올려 바로 배포할 수 있도록 Firebase CDN ESM 모듈이 포함된 단일 HTML 문서를 제공합니다.
              </p>
            </div>

            <div className="flex items-center gap-2.5 shrink-0">
              <button
                type="button"
                onClick={handleCopyStandaloneHtml}
                disabled={exportBusy}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
              >
                {copiedHtml ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-700" />
                    <span>HTML 복사됨</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    <span>HTML 코드 복사</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={handleDownloadStandaloneHtml}
                disabled={exportBusy}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                <span>index.html 다운로드</span>
              </button>
            </div>
          </div>

          {exportError && (
            <div className="p-3 bg-red-50 border border-red-200 rounded-lg flex items-start gap-2 text-xs text-red-700">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{exportError}</span>
            </div>
          )}

          <ol className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2 border-t border-slate-200 text-xs text-slate-600">
            <li className="space-y-1">
              <div className="font-semibold text-slate-900">01. 단일 파일 업로드</div>
              <p className="leading-relaxed">
                다운로드한 <code className="font-mono text-slate-800">index.html</code> 파일을 GitHub 저장소 루트에 업로드하고 Pages를 활성화합니다.
              </p>
            </li>
            <li className="space-y-1">
              <div className="font-semibold text-slate-900">02. 승인된 도메인 등록</div>
              <p className="leading-relaxed">
                Firebase 콘솔의 Authentication &gt; Settings &gt; Authorized domains에{' '}
                <code className="font-mono text-slate-800">&lt;username&gt;.github.io</code>를 추가합니다.
              </p>
            </li>
            <li className="space-y-1">
              <div className="font-semibold text-slate-900">03. 즉시 운영 시작</div>
              <p className="leading-relaxed">
                별도 서버나 빌드 없이 GitHub Pages URL에서 Google 로그인 후 동일한 Firestore 데이터베이스와 실시간 연동됩니다.
              </p>
            </li>
          </ol>
        </section>
      </main>
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <LostAndFoundWorkspace />
    </ErrorBoundary>
  );
}
