'use client';

import { useState, useEffect, Suspense, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { format, parseISO, startOfWeek, endOfWeek, addWeeks } from 'date-fns';
import { sv } from 'date-fns/locale';
import { Search, Utensils, ChefHat, Leaf, Fish, AlertCircle, Heart, RefreshCw, Share2, Coffee, X, ExternalLink, Cookie, Pencil } from 'lucide-react';
import { DayMenu, SchoolMeal, Dish, DEFAULT_DISHES, generateMockSuggestion, processMenu, extractDistributorId } from '@/utils/menuUtils';
import { isNativeApp } from '@/utils/capacitorDetection';
import { triggerLightHaptic, triggerMediumHaptic, triggerSuccessHaptic } from '@/utils/hapticsUtils';
import { showBannerAd } from '@/utils/admobUtils';

const STORAGE_KEYS = {
  LAST_SCHOOL: 'mm_last_school',
  SAVED_MENUS: 'mm_saved_menus',
  PREFERENCES: 'mm_preferences',
};

const MAX_CACHED_MENU_ENTRIES = 15;

interface SavedMenuEntry {
  updatedAt: number;
  menu: DayMenu[];
}

function getMenuCacheKey(schoolId: string, startDate: string): string {
  return `${extractDistributorId(schoolId)}_${startDate}`;
}

function loadLastSchool(): { id: string; name: string } | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.LAST_SCHOOL);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const id = extractDistributorId(parsed?.id || '');
    if (!id) return null;
    return { id, name: typeof parsed?.name === 'string' ? parsed.name : '' };
  } catch (e) {
    console.error('Failed to parse last school', e);
    return null;
  }
}

function saveLastSchool(id: string, name: string) {
  const cleanId = extractDistributorId(id);
  if (!cleanId) return;
  try {
    localStorage.setItem(STORAGE_KEYS.LAST_SCHOOL, JSON.stringify({ id: cleanId, name }));
  } catch (e) {
    console.error('Failed to save last school', e);
  }
}

function loadSavedMenusMap(): Record<string, SavedMenuEntry> {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.SAVED_MENUS);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (e) {
    console.error('Failed to parse saved menus', e);
    return {};
  }
}

function getSavedMenuFromStorage(schoolId: string, startDate: string): DayMenu[] | null {
  const key = getMenuCacheKey(schoolId, startDate);
  const map = loadSavedMenusMap();
  const entry = map[key];
  if (!entry || !Array.isArray(entry.menu) || entry.menu.length === 0) return null;
  return entry.menu;
}

function saveMenuToStorage(schoolId: string, startDate: string, menuToSave: DayMenu[]) {
  const cleanId = extractDistributorId(schoolId);
  if (!cleanId || !startDate || !menuToSave || menuToSave.length === 0) return;
  try {
    const map = loadSavedMenusMap();
    const key = getMenuCacheKey(cleanId, startDate);
    map[key] = { updatedAt: Date.now(), menu: menuToSave };

    const entries = Object.entries(map)
      .sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0))
      .slice(0, MAX_CACHED_MENU_ENTRIES);

    localStorage.setItem(STORAGE_KEYS.SAVED_MENUS, JSON.stringify(Object.fromEntries(entries)));
  } catch (e) {
    console.error('Failed to save menu to storage', e);
  }
}

function clearSavedMenuFromStorage(schoolId: string, startDate: string) {
  const cleanId = extractDistributorId(schoolId);
  if (!cleanId || !startDate) return;
  try {
    const map = loadSavedMenusMap();
    const key = getMenuCacheKey(cleanId, startDate);
    if (key in map) {
      delete map[key];
      localStorage.setItem(STORAGE_KEYS.SAVED_MENUS, JSON.stringify(map));
    }
  } catch (e) {
    console.error('Failed to clear saved menu from storage', e);
  }
}

interface DinnerAppProps {
  initialMenu?: DayMenu[];
  initialSchool?: { distributorId: string; name: string };
}

export default function DinnerApp({ initialMenu, initialSchool }: DinnerAppProps) {
  const router = useRouter();
  const defaultId = extractDistributorId(initialSchool?.distributorId || '');
  const defaultName = initialSchool?.name || '';

  // Navigation State — week offset relative to current week
  const [weekOffset, setWeekOffset] = useState(0);

  // Initialise state with SSR data if provided
  const [distributorId, setDistributorId] = useState(defaultId);
  const [selectedSchoolName, setSelectedSchoolName] = useState(defaultName);
  const [searchQuery, setSearchQuery] = useState(defaultName);
  const [loading, setLoading] = useState(false);
  const [menu, setMenu] = useState<DayMenu[]>(initialMenu || []);
  const [error, setError] = useState('');

  // Search State
  const [searchResults, setSearchResults] = useState<{ id: string, name: string, locality: string, url: string }[]>([]);
  const [showResults, setShowResults] = useState(false);

  // Favorites & Custom Dishes State
  const [favorites, setFavorites] = useState<{ name: string; url: string }[]>([]);
  const [favoriteDishNames, setFavoriteDishNames] = useState<string[]>([]);
  const [customDishes, setCustomDishes] = useState<any[]>([]); // Using any for simplicity in this specific block, ideally typed
  const [recentDishes, setRecentDishes] = useState<string[]>([]);
  const [showAddDish, setShowAddDish] = useState(false);
  const [newDish, setNewDish] = useState({ dish: '', description: '', vegetarian: false, tags: '' });
  const [editingDay, setEditingDay] = useState<string | null>(null);
  const [editSearchQuery, setEditSearchQuery] = useState('');

  // Ad Overlay State
  const [showAd, setShowAd] = useState(false);
  const [copySuccess, setCopySuccess] = useState(false);

  const handleCopyCode = (code: string) => {
    navigator.clipboard.writeText(code);
    setCopySuccess(true);
    setTimeout(() => setCopySuccess(false), 2000);

    // Öppna Mathem (byt ut länken till din affiliate-länk senare)
    setTimeout(() => {
      window.open('https://www.mathem.se', '_blank');
    }, 500);
  };

  const [preferences, setPreferences] = useState({
    vegetarian: false,
    noPork: false,
    noFish: false,
  });

  // Read URL param and fetch
  // Track fetching to prevent loops
  const lastFetchedKey = useRef('');
  const [initialLoadDone, setInitialLoadDone] = useState(false);
  const currentDistributorId = useRef('');

  // Helper to compute week start/end dates from offset
  const getWeekDates = (offset: number) => {
    const targetWeek = addWeeks(new Date(), offset);
    const start = startOfWeek(targetWeek, { weekStartsOn: 1 }); // Monday
    const end = endOfWeek(targetWeek, { weekStartsOn: 1 }); // Sunday
    return {
      startDate: format(start, 'yyyy-MM-dd'),
      endDate: format(end, 'yyyy-MM-dd'),
    };
  };

  // Load from LocalStorage & URL params on Mount (Client Side Only)
  useEffect(() => {
    let parsedFavorites: { name: string; url: string }[] = [];
    const savedFavs = localStorage.getItem('mm_favorites');
    if (savedFavs) {
      try {
        const parsed = JSON.parse(savedFavs);
        parsedFavorites = parsed.map((f: any) => ({ ...f, url: extractDistributorId(f.url) }));
        setFavorites(parsedFavorites);
      } catch (e) {
        console.error("Failed to parse favorites", e);
      }
    }

    const savedDishes = localStorage.getItem('mm_custom_dishes');
    if (savedDishes) {
      try {
        setCustomDishes(JSON.parse(savedDishes));
      } catch (e) {
        console.error("Failed to parse custom dishes", e);
      }
    }

    const savedFavDishes = localStorage.getItem('mm_favorite_dishes');
    if (savedFavDishes) {
      try {
        setFavoriteDishNames(JSON.parse(savedFavDishes));
      } catch (e) {
        console.error("Failed to parse favorite dishes", e);
      }
    }

    const savedRecent = localStorage.getItem('mm_recent_dishes');
    if (savedRecent) {
      try {
        setRecentDishes(JSON.parse(savedRecent));
      } catch (e) {
        console.error("Failed to parse recent dishes", e);
      }
    }

    let loadedPrefs = { vegetarian: false, noPork: false, noFish: false };
    const savedPrefs = localStorage.getItem(STORAGE_KEYS.PREFERENCES);
    if (savedPrefs) {
      try {
        const parsed = JSON.parse(savedPrefs);
        loadedPrefs = {
          vegetarian: Boolean(parsed?.vegetarian),
          noPork: Boolean(parsed?.noPork),
          noFish: Boolean(parsed?.noFish),
        };
        setPreferences(loadedPrefs);
      } catch (e) {
        console.error("Failed to parse preferences", e);
      }
    }

    // Ladda native bannerannons om appen körs på iOS/Android
    if (isNativeApp()) {
      showBannerAd();
    }

    const params = new URLSearchParams(window.location.search);
    const schoolParam = params.get('school');
    const nameParam = params.get('name');
    const hasUrlSuggestions = Array.from(params.keys()).some(k => k.startsWith('s_'));
    const savedSchool = loadLastSchool();

    let activeId = defaultId;
    let activeName = defaultName;

    if (schoolParam) {
      activeId = extractDistributorId(schoolParam);
      const favMatch = parsedFavorites.find(f => extractDistributorId(f.url) === activeId);
      activeName =
        nameParam ||
        (savedSchool?.id === activeId ? savedSchool.name : '') ||
        favMatch?.name ||
        (activeId === defaultId ? defaultName : '');
      saveLastSchool(activeId, activeName);
    } else if (savedSchool?.id) {
      activeId = savedSchool.id;
      const favMatch = parsedFavorites.find(f => extractDistributorId(f.url) === activeId);
      activeName = savedSchool.name || favMatch?.name || (activeId === defaultId ? defaultName : '');
    } else if (defaultId) {
      saveLastSchool(defaultId, defaultName);
    }

    setDistributorId(activeId);
    setSelectedSchoolName(activeName);
    setSearchQuery(activeName);

    const { startDate } = getWeekDates(0);
    const cachedMenu = getSavedMenuFromStorage(activeId, startDate);
    const hasActiveDietaryPrefs = loadedPrefs.vegetarian || loadedPrefs.noPork || loadedPrefs.noFish;

    if (!hasUrlSuggestions && cachedMenu && cachedMenu.length > 0) {
      setMenu(cachedMenu);
      currentDistributorId.current = activeId;
    } else if (!hasUrlSuggestions && activeId === defaultId && initialMenu && initialMenu.length > 0 && !hasActiveDietaryPrefs) {
      saveMenuToStorage(activeId, startDate, initialMenu);
      currentDistributorId.current = activeId;
      lastFetchedKey.current = `${activeId}_0`;
    } else if (activeId !== defaultId) {
      setMenu([]);
    }

    setInitialLoadDone(true);
  }, []);

  // Save to LocalStorage (guarded until initial load finishes)
  useEffect(() => {
    if (!initialLoadDone) return;
    localStorage.setItem('mm_favorites', JSON.stringify(favorites));
  }, [favorites, initialLoadDone]);

  useEffect(() => {
    if (!initialLoadDone) return;
    localStorage.setItem('mm_custom_dishes', JSON.stringify(customDishes));
  }, [customDishes, initialLoadDone]);

  useEffect(() => {
    if (!initialLoadDone) return;
    localStorage.setItem('mm_favorite_dishes', JSON.stringify(favoriteDishNames));
  }, [favoriteDishNames, initialLoadDone]);

  useEffect(() => {
    if (!initialLoadDone) return;
    localStorage.setItem('mm_recent_dishes', JSON.stringify(recentDishes));
  }, [recentDishes, initialLoadDone]);

  useEffect(() => {
    if (!initialLoadDone) return;
    localStorage.setItem(STORAGE_KEYS.PREFERENCES, JSON.stringify(preferences));
  }, [preferences, initialLoadDone]);

  useEffect(() => {
    if (!initialLoadDone || !distributorId || menu.length === 0) return;
    if (currentDistributorId.current !== distributorId) return;
    try {
      const menuWeekStart = format(startOfWeek(parseISO(menu[0].date), { weekStartsOn: 1 }), 'yyyy-MM-dd');
      saveMenuToStorage(distributorId, menuWeekStart, menu);
    } catch (e) {
      console.error('Failed to save active menu', e);
    }
  }, [menu, distributorId, initialLoadDone]);

  const recordRecentDishes = (dishNames: string[]) => {
    if (!dishNames || dishNames.length === 0) return;
    setRecentDishes(prev => {
      const filtered = prev.filter(d => !dishNames.includes(d));
      const updated = [...dishNames, ...filtered].slice(0, 30);
      try {
        localStorage.setItem('mm_recent_dishes', JSON.stringify(updated));
      } catch (e) {}
      return updated;
    });
  };

  // Sync state BACK to URL (Deep linking)
  useEffect(() => {
    if (!distributorId || !initialLoadDone) return;
    if (currentDistributorId.current !== distributorId) return;

    const params = new URLSearchParams(window.location.search);
    let needsUpdate = false;

    // Sync School
    if (params.get('school') !== distributorId) {
      params.set('school', distributorId);
      needsUpdate = true;
    }

    // Sync Name (to preserve characters like Ö)
    const currentNameParam = params.get('name');
    if (selectedSchoolName && currentNameParam !== selectedSchoolName) {
      params.set('name', selectedSchoolName);
      needsUpdate = true;
    }

    // Sync Suggestions
    if (menu.length > 0) {
      const validSuggestionKeys = new Set(
        menu.filter(day => day.dinnerSuggestion).map(day => `s_${day.date}`)
      );
      Array.from(params.keys()).forEach(key => {
        if (key.startsWith('s_') && !validSuggestionKeys.has(key)) {
          params.delete(key);
          needsUpdate = true;
        }
      });

      menu.forEach(day => {
        if (day.dinnerSuggestion) {
          const key = `s_${day.date}`;
          if (params.get(key) !== day.dinnerSuggestion.dish) {
            params.set(key, day.dinnerSuggestion.dish);
            needsUpdate = true;
          }
        }
      });
    }

    if (needsUpdate) {
      window.history.replaceState(null, '', `?${params.toString()}`);
    }
  }, [distributorId, menu, selectedSchoolName, initialLoadDone]);

  const handleShare = async () => {
    triggerLightHaptic();
    const shareTitle = 'Middagsmeny';

    // 1. Skapa den snygga listan för textmeddelandet
    const dishList = menu
      .filter(day => day.dinnerSuggestion)
      .map(day => {
        const dayName = format(parseISO(day.date), 'eeee', { locale: sv });
        const capitalizedDay = dayName.charAt(0).toUpperCase() + dayName.slice(1);
        return `• ${capitalizedDay}: ${day.dinnerSuggestion!.dish}`;
      })
      .join('\n');

    const finalUrl = window.location.href;
    const shareText = `Här är veckans middagsplanering:\n\n${dishList}\n\nKolla in hela matsedeln här:\n${finalUrl}`;

    try {
      if (isNativeApp()) {
        const { Share } = await import('@capacitor/share');
        await Share.share({
          title: shareTitle,
          text: shareText,
          url: finalUrl,
          dialogTitle: 'Dela veckans middagar',
        });
        return;
      }

      if (navigator.share) {
        await navigator.share({
          title: shareTitle,
          text: shareText,
          url: finalUrl,
        });
      }
      else if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(shareText);
        alert('Planeringen och länk är kopierad!');
      }
      else {
        const textArea = document.createElement("textarea");
        textArea.value = shareText;
        document.body.appendChild(textArea);
        textArea.select();
        document.execCommand('copy');
        alert('Planeringen och länk är kopierad!');
        document.body.removeChild(textArea);
      }
    } catch (err) {
      if ((err as Error).name !== 'AbortError') console.error('Error sharing:', err);
    }
  };

  // Debounce search could be better, but simple async for now
  const handleSearch = async (query: string) => {
    setSearchQuery(query);
    setError('');
    if (query.length < 2) {
      setSearchResults([]);
      return;
    }

    try {
      const res = await fetch(`/api/search?q=${encodeURIComponent(query)}`);
      const data = await res.json();
      if (data.results) {
        const sorted = data.results.sort((a: any, b: any) => a.name.localeCompare(b.name, 'sv'));
        setSearchResults(sorted);
        setShowResults(true);
      }
    } catch (e) {
      console.error("Search failed", e);
    }
  };

  const selectSchool = (school: { id: string, name: string }) => {
    triggerLightHaptic();
    const cleanId = extractDistributorId(school.id);
    // Clear URL suggestion params so the newly selected school gets its own menu
    const params = new URLSearchParams(window.location.search);
    Array.from(params.keys()).forEach(key => {
      if (key.startsWith('s_')) params.delete(key);
    });
    const nextSearch = params.toString();
    window.history.replaceState(null, '', nextSearch ? `?${nextSearch}` : window.location.pathname);
    lastFetchedKey.current = '';

    setDistributorId(cleanId);
    setSelectedSchoolName(school.name);
    setSearchQuery(school.name);
    setWeekOffset(0);
    setSearchResults([]);
    setShowResults(false);
    saveLastSchool(cleanId, school.name);
  };

  const toggleFavorite = () => {
    triggerSuccessHaptic();
    const cleanId = extractDistributorId(distributorId);
    const exists = favorites.find(f => extractDistributorId(f.url) === cleanId);
    if (exists) {
      setFavorites(favorites.filter(f => extractDistributorId(f.url) !== cleanId));
    } else {
      const name = selectedSchoolName && selectedSchoolName.length > 2 ? selectedSchoolName : 'Min Skola';
      setFavorites([...favorites, { name, url: cleanId }]);
    }
  };

  const toggleDishFavorite = (dishName: string) => {
    triggerSuccessHaptic();
    if (favoriteDishNames.includes(dishName)) {
      setFavoriteDishNames(favoriteDishNames.filter(n => n !== dishName));
    } else {
      setFavoriteDishNames([...favoriteDishNames, dishName]);
    }
  };

  // Helper to get current favorite status
  const isFavorite = favorites.some(f => extractDistributorId(f.url) === extractDistributorId(distributorId));

  const handleAddDish = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newDish.dish) return;

    const dishObj = {
      dish: newDish.dish,
      description: newDish.description,
      vegetarian: newDish.vegetarian,
      tags: newDish.tags.split(',').map(t => t.trim()),
      avoidIfSchoolServes: [] // Simplified for custom dishes
    };

    setCustomDishes([...customDishes, dishObj]);
    setNewDish({ dish: '', description: '', vegetarian: false, tags: '' });
    setShowAddDish(false);
  };

  const handleSelectManualDish = (date: string, selectedDish: any) => {
    setMenu(prevMenu => prevMenu.map(day => {
      if (day.date === date) {
        return {
          ...day,
          dinnerSuggestion: {
            dish: selectedDish.dish,
            description: selectedDish.description,
            vegetarian: selectedDish.vegetarian,
            recipeLink: `https://www.google.com/search?q=recept+${encodeURIComponent(selectedDish.dish)}`,
            matchReason: 'Manuellt valt förslag'
          }
        };
      }
      return day;
    }));
    setEditingDay(null);
    setEditSearchQuery('');
  };

  const handleSetCustomManualDish = (date: string, dishName: string) => {
    if (!dishName) return;
    const selectedDish = {
      dish: dishName,
      description: 'Eget förslag',
      vegetarian: false,
    };
    handleSelectManualDish(date, selectedDish);
  };


  const regenerateSuggestion = (date: string) => {
    triggerMediumHaptic();
    setMenu(prevMenu => {
      // Collect all OTHER dishes currently showing to avoid duplicates
      const otherDishes = prevMenu
        .filter(day => day.date !== date && day.dinnerSuggestion)
        .map(day => day.dinnerSuggestion!.dish);

      // Add the CURRENT dish to avoid list too so we don't suggest the same one immediately
      const currentDay = prevMenu.find(d => d.date === date);
      if (currentDay?.dinnerSuggestion) {
        otherDishes.push(currentDay.dinnerSuggestion.dish);
      }

      return prevMenu.map(day => {
        if (day.date === date) {
          const newSuggestion = generateMockSuggestion(
            day.schoolMeals,
            preferences,
            customDishes,
            favoriteDishNames,
            otherDishes,
            undefined,
            recentDishes
          );
          if (newSuggestion) {
            recordRecentDishes([newSuggestion.dish]);
          }
          return {
            ...day,
            dinnerSuggestion: newSuggestion
          };
        }
        return day;
      });
    });
  };

  const fetchMenu = async (overrideOffset?: number, clearSuggestions = false) => {
    if (!initialLoadDone) return;
    const activeId = extractDistributorId(distributorId);
    const activeOffset = overrideOffset !== undefined ? overrideOffset : weekOffset;

    if (!activeId) return;

    // Build a unique key to prevent re-fetching the same data
    const fetchKey = `${activeId}_${activeOffset}`;
    if (fetchKey === lastFetchedKey.current && !clearSuggestions) return;
    lastFetchedKey.current = fetchKey;

    const { startDate, endDate } = getWeekDates(activeOffset);
    const cachedMenu = !clearSuggestions ? getSavedMenuFromStorage(activeId, startDate) : null;
    const savedSuggestionsByDate = new Map<string, NonNullable<DayMenu['dinnerSuggestion']>>();

    if (clearSuggestions) {
      // Clear all suggestion params from the URL and saved menu for this week to allow a fresh shuffle
      const params = new URLSearchParams(window.location.search);
      Array.from(params.keys()).forEach(key => {
        if (key.startsWith('s_')) params.delete(key);
      });
      const nextSearch = params.toString();
      window.history.replaceState(null, '', nextSearch ? `?${nextSearch}` : window.location.pathname);
      clearSavedMenuFromStorage(activeId, startDate);
    } else if (cachedMenu && cachedMenu.length > 0) {
      cachedMenu.forEach(day => {
        if (day.dinnerSuggestion) {
          savedSuggestionsByDate.set(day.date, day.dinnerSuggestion);
        }
      });
      setMenu(cachedMenu);
      currentDistributorId.current = activeId;
    } else if (currentDistributorId.current !== activeId) {
      setMenu([]);
    }

    setLoading(true);
    setError('');

    try {
      const res = await fetch(`/api/menu?distributorId=${encodeURIComponent(activeId)}&startDate=${startDate}&endDate=${endDate}`);

      // If a newer fetch has started, discard this stale response
      if (fetchKey !== lastFetchedKey.current) return;

      if (!res.ok) throw new Error('Kunde inte hämta menyn');
      const data = await res.json();

      if (fetchKey !== lastFetchedKey.current) return;

      if (!data.meals || data.meals.length === 0) {
        setMenu([]);
        currentDistributorId.current = activeId;
        clearSavedMenuFromStorage(activeId, startDate);
        setLoading(false);
        return;
      }

      // Group by date
      const grouped = new Map<string, SchoolMeal[]>();
      data.meals.forEach((m: SchoolMeal) => {
        const date = m.date.split('T')[0];
        if (!grouped.has(date)) grouped.set(date, []);
        grouped.get(date)?.push(m);
      });

      const processedMenu: DayMenu[] = [];
      const usedDishes: string[] = [];
      const sortedDates = Array.from(grouped.keys()).sort();
      const currentParams = new URLSearchParams(window.location.search);
      const newSuggestedDishes: string[] = [];

      for (const date of sortedDates) {
        const mealsForDay = grouped.get(date)!;
        const sharedDish = currentParams.get('s_' + date) || undefined;
        const savedSuggestion = savedSuggestionsByDate.get(date);

        let suggestion: DayMenu['dinnerSuggestion'];
        if (sharedDish && (!savedSuggestion || savedSuggestion.dish !== sharedDish)) {
          suggestion = generateMockSuggestion(
            mealsForDay,
            preferences,
            customDishes,
            favoriteDishNames,
            usedDishes,
            sharedDish,
            recentDishes
          );
        } else if (savedSuggestion) {
          suggestion = savedSuggestion;
        } else {
          suggestion = generateMockSuggestion(
            mealsForDay,
            preferences,
            customDishes,
            favoriteDishNames,
            usedDishes,
            undefined,
            recentDishes
          );
          if (suggestion) {
            newSuggestedDishes.push(suggestion.dish);
          }
        }

        if (suggestion) {
          usedDishes.push(suggestion.dish);
        }

        processedMenu.push({
          date,
          schoolMeals: mealsForDay,
          dinnerSuggestion: suggestion,
        });
      }

      if (newSuggestedDishes.length > 0) {
        recordRecentDishes(newSuggestedDishes);
      }

      currentDistributorId.current = activeId;
      saveMenuToStorage(activeId, startDate, processedMenu);
      setMenu(processedMenu);
    } catch (err: any) {
      if (cachedMenu && cachedMenu.length > 0) {
        console.warn('Could not refresh menu from server, keeping cached menu:', err);
      } else {
        setError(err.message);
      }
    } finally {
      setLoading(false);
    }
  };

  // Trigger fetch when distributorId, weekOffset, or initialLoadDone changes
  useEffect(() => {
    if (!initialLoadDone) return;
    fetchMenu();
  }, [distributorId, weekOffset, initialLoadDone]);


  return (
    <>
      <main className="max-w-4xl mx-auto p-6 space-y-8">
        {/* Settings / Search */}
        <div className="bg-white dark:bg-slate-900 rounded-xl shadow-sm p-6 space-y-6 border border-slate-100 dark:border-slate-800 transition-colors">

          {/* RAD 1: Sökfält & Se meny */}
          <div className="flex flex-col md:flex-row gap-4">
            <div className="flex-1 md:flex-[4] relative group">
              <Search className="absolute left-3 top-3 text-slate-400 w-5 h-5" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => handleSearch(e.target.value)}
                onFocus={() => setShowResults(true)}
                placeholder="Sök skola (t.ex. Malmö)..."
                className="w-full pl-10 pr-10 py-2 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-white rounded-lg focus:ring-2 focus:ring-brand-yellow outline-none transition-all h-[42px]"
              />
              {searchQuery && (
                <button
                  onClick={() => {
                    setSearchQuery('');
                    setSearchResults([]);
                    setShowResults(false);
                  }}
                  className="absolute right-3 top-2.5 text-slate-400 hover:text-brand-blue"
                >
                  <X className="w-5 h-5" />
                </button>
              )}

              {/* Search Results Dropdown */}
              {showResults && searchResults.length > 0 && (
                <div className="absolute top-full left-0 right-0 z-[100] mt-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl shadow-2xl max-h-80 overflow-y-auto animate-in fade-in slide-in-from-top-2 duration-200">
                  <div className="p-2 border-b border-slate-50 dark:border-slate-700 sticky top-0 bg-white/95 dark:bg-slate-800/95 backdrop-blur-sm z-10">
                    <span className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest pl-2">Sökresultat</span>
                  </div>
                  {searchResults.map((school) => (
                    <button
                      key={school.id}
                      onClick={() => selectSchool(school)}
                      className="w-full text-left px-4 py-3 hover:bg-slate-50 dark:hover:bg-slate-750 transition-colors border-b border-slate-50 dark:border-slate-700/60 last:border-0 flex flex-col gap-0.5"
                    >
                      <span className="text-sm font-semibold text-slate-800 dark:text-white">{school.name}</span>
                      <span className="text-[10px] text-slate-400 dark:text-slate-400 uppercase tracking-widest font-bold">{school.locality}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <button
              onClick={() => { lastFetchedKey.current = ''; fetchMenu(undefined, true); }}
              disabled={loading}
              className="md:flex-1 h-[42px] bg-brand-blue hover:bg-brand-dark text-white rounded-lg font-medium transition-colors disabled:opacity-50 whitespace-nowrap shadow-sm"
            >
              {loading ? 'Hämtar...' : 'Se meny'}
            </button>
          </div >

          {/* RAD 2: Funktioner */}
          < div className="grid grid-cols-1 md:grid-cols-3 gap-3" >
            <button
              onClick={toggleFavorite}
              className={`h-[42px] rounded-lg border transition-colors flex items-center justify-center gap-2 group ${isFavorite ? 'bg-brand-yellow text-brand-dark border-brand-yellow shadow-sm' : 'bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-400 hover:text-brand-yellow hover:border-brand-yellow'}`}
              title={isFavorite ? "Ta bort från genvägar" : "Spara skola till dina genvägar"}
            >
              <Heart className={`w-4 h-4 ${isFavorite ? 'fill-current' : 'group-hover:scale-110 transition-transform'}`} />
              <span className="text-sm font-bold">{isFavorite ? 'Sparad skola' : 'Spara skola'}</span>
            </button>

            <button
              onClick={handleShare}
              className="h-[42px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:text-brand-blue hover:border-brand-blue transition-colors flex items-center justify-center gap-2"
              title="Kopiera och dela veckans middagar"
            >
              <Share2 className="w-4 h-4" />
              <span className="text-sm font-medium">Dela veckomeny</span>
            </button>

            <button
              onClick={() => { 
                triggerMediumHaptic();
                lastFetchedKey.current = ''; 
                fetchMenu(undefined, true); 
              }}
              disabled={loading}
              className="h-[42px] bg-brand-yellow hover:bg-[#ffc800] text-brand-dark rounded-lg font-bold transition-colors disabled:opacity-50 flex items-center justify-center gap-2 shadow-sm"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
              <span className="text-sm">Slumpa ny meny</span>
            </button>
          </div >

          {
            favorites.length > 0 && (
              <div className="flex flex-col gap-1.5 pt-1">
                <span className="text-[10px] font-bold text-slate-400 uppercase tracking-widest flex items-center gap-1.5">
                  <Heart className="w-3 h-3 text-brand-red" /> Mina sparade skolor
                </span>
                <div className="flex gap-2 overflow-x-auto pb-2 scrollbar-hide py-1">
                  {favorites.map((fav, i) => (
                    <div key={i} className="relative group/fav">
                      <button
                        onClick={() => {
                          selectSchool({ id: fav.url, name: fav.name });
                        }}
                        className={`whitespace-nowrap px-3 py-1.5 pr-8 text-xs font-medium rounded-full border transition-all ${distributorId === fav.url ? 'bg-brand-blue text-white border-brand-blue shadow-md' : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-brand-blue hover:text-brand-blue'}`}
                      >
                        {fav.name}
                      </button>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setFavorites(favorites.filter(f => f.url !== fav.url));
                        }}
                        className={`absolute right-2 top-1/2 -translate-y-1/2 p-0.5 rounded-full hover:bg-black/10 transition-colors ${distributorId === fav.url ? 'text-white/70 hover:text-white' : 'text-slate-400 hover:text-brand-red'}`}
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )
          }

          < div className="flex flex-wrap items-center justify-between pt-2 border-t border-slate-100 gap-y-3 gap-x-4 mt-2" >
            <div className="flex flex-wrap gap-2">
              <button
                onClick={() => setPreferences({ ...preferences, vegetarian: !preferences.vegetarian })}
                className={`flex items-center gap-2 px-3 py-1.5 rounded-full text-sm font-medium transition-colors border ${preferences.vegetarian
                  ? 'bg-green-100 text-green-800 border-green-200'
                  : 'bg-white text-slate-600 border-slate-200 hover:border-green-200 hover:text-green-700'
                  }`}
              >
                <Leaf className="w-4 h-4" />
                Vegetariskt
              </button>

              <button
                onClick={() => setPreferences({ ...preferences, noPork: !preferences.noPork })}
                className={`flex items-center gap-2 px-3 py-1.5 rounded-full text-sm font-medium transition-colors border ${preferences.noPork
                  ? 'bg-rose-100 text-rose-800 border-rose-200'
                  : 'bg-white text-slate-600 border-slate-200 hover:border-rose-200 hover:text-rose-700'
                  }`}
              >
                <span className="text-lg leading-none" role="img" aria-label="No Pork">🐷</span>
                Fläskfritt
              </button>

              <button
                onClick={() => setPreferences({ ...preferences, noFish: !preferences.noFish })}
                className={`flex items-center gap-2 px-3 py-1.5 rounded-full text-sm font-medium transition-colors border ${preferences.noFish
                  ? 'bg-blue-100 text-blue-800 border-blue-200'
                  : 'bg-white text-slate-600 border-slate-200 hover:border-blue-200 hover:text-blue-700'
                  }`}
              >
                <Fish className="w-4 h-4" />
                Fiskfritt
              </button>
            </div>

            <button
              onClick={() => setShowAddDish(!showAddDish)}
              className="text-sm font-medium text-brand-blue hover:text-brand-dark hover:underline"
            >
              + Lägg till egen rätt
            </button>
          </div >

          {/* Add Custom Dish Form */}
          {
            showAddDish && (
              <div className="bg-slate-50 p-4 rounded-lg border border-slate-200 mt-2 animate-in fade-in slide-in-from-top-2">
                <h3 className="font-semibold text-slate-700 mb-3 text-sm">Lägg till egen maträtt</h3>
                <form onSubmit={handleAddDish} className="space-y-3">
                  <div>
                    <input
                      type="text"
                      placeholder="Namn på maträtt..."
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded focus:ring-1 focus:ring-brand-blue outline-none"
                      value={newDish.dish}
                      onChange={e => setNewDish({ ...newDish, dish: e.target.value })}
                      required
                    />
                  </div>
                  <div>
                    <input
                      type="text"
                      placeholder="Kort beskrivning..."
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded focus:ring-1 focus:ring-brand-blue outline-none"
                      value={newDish.description}
                      onChange={e => setNewDish({ ...newDish, description: e.target.value })}
                    />
                  </div>
                  <div className="flex flex-wrap gap-3">
                    <input
                      type="text"
                      placeholder="Taggar (t.ex. pasta, soup)..."
                      className="flex-1 min-w-[150px] px-3 py-2 text-sm border border-slate-300 rounded focus:ring-1 focus:ring-brand-blue outline-none"
                      value={newDish.tags}
                      onChange={e => setNewDish({ ...newDish, tags: e.target.value })}
                    />
                    <label className="flex items-center gap-2 cursor-pointer bg-white px-3 py-2 border border-slate-300 rounded shrink-0">
                      <input
                        type="checkbox"
                        checked={newDish.vegetarian}
                        onChange={e => setNewDish({ ...newDish, vegetarian: e.target.checked })}
                        className="rounded text-brand-blue"
                      />
                      <span className="text-sm text-slate-600">Vegetarisk</span>
                    </label>
                  </div>
                  <div className="flex flex-wrap justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setShowAddDish(false)}
                      className="px-3 py-1.5 text-xs font-medium text-slate-500 hover:text-slate-700"
                    >
                      Avbryt
                    </button>
                    <button
                      type="submit"
                      className="px-6 py-1.5 text-xs font-medium bg-brand-blue text-white rounded hover:bg-brand-dark transition-colors"
                    >
                      Spara rätt
                    </button>
                  </div>
                </form>
              </div>
            )
          }
        </div >

        {error && (
          <div className="p-4 bg-red-50 text-red-700 rounded-lg flex items-center gap-2">
            <AlertCircle className="w-5 h-5" />
            {error}
          </div>
        )
        }

        {/* Weekly Navigation */}
        <div className="flex justify-between items-center pt-2">
          <button
            onClick={() => {
              triggerLightHaptic();
              setWeekOffset(prev => prev - 1);
            }}
            disabled={loading}
            className="flex items-center gap-2 px-4 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-sm font-medium text-slate-600 dark:text-slate-300 hover:text-brand-blue hover:border-brand-blue disabled:opacity-50 disabled:cursor-not-allowed transition-all"
          >
            &larr; Föregående vecka
          </button>

          <button
            onClick={() => {
              triggerLightHaptic();
              setWeekOffset(prev => prev + 1);
            }}
            disabled={loading}
            className="flex items-center gap-2 px-4 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-sm font-medium text-slate-600 dark:text-slate-300 hover:text-brand-blue hover:border-brand-blue disabled:opacity-50 disabled:cursor-not-allowed transition-all"
          >
            Nästa vecka &rarr;
          </button>
        </div>

        {/* current school title */}
        {
          menu.length > 0 && selectedSchoolName && (
            <div className="text-center space-y-1">
              <h2 className="text-xl font-bold text-slate-800 dark:text-white">{selectedSchoolName}</h2>
              <p className="text-xs text-slate-400 dark:text-slate-500 uppercase tracking-widest font-bold">Aktuell matsedel</p>
            </div>
          )
        }

        {/* Inline Advertisement Block - Endast på webben, aldrig i native app */}
        {!isNativeApp() && menu.length > 0 && (
          <div className="w-full bg-slate-50 border-2 border-dashed border-slate-200 rounded-xl p-4 flex flex-col items-center justify-center my-6 min-h-[150px] relative">
            <span className="text-[10px] text-slate-400 font-bold uppercase tracking-widest mb-2 bg-slate-100 px-2 py-1 rounded">Annonsplats</span>

            {/* Ad Container */}
            <div className="w-full max-w-[728px] flex items-center justify-center text-slate-300 text-xs min-h-[100px]">
              {/* This text is behind the ad, visible only until ad loads */}
              <div className="absolute inset-0 flex items-center justify-center pointer-events-none z-0">
                <p className="text-slate-300 font-medium">Här kommer en annons...</p>
              </div>

              <div className="relative z-10 w-full">
                <ins className="adsbygoogle"
                  style={{ display: 'block' }}
                  data-ad-client="ca-pub-5713849466989513"
                  data-ad-slot="auto"
                  data-ad-format="auto"
                  data-full-width-responsive="true"></ins>
                <script>
                  {`(adsbygoogle = window.adsbygoogle || []).push({});`}
                </script>
              </div>
            </div>
          </div>
        )}

        {/* Weekly Menu */}
        <div className="space-y-6">
          {menu.length === 0 && !loading && distributorId && (
            <div className="bg-white dark:bg-slate-900 rounded-xl shadow-sm border border-slate-200 dark:border-slate-800 p-12 text-center space-y-4">
              <div className="w-16 h-16 bg-slate-100 dark:bg-slate-800 rounded-full flex items-center justify-center mx-auto text-slate-400">
                <AlertCircle className="w-8 h-8" />
              </div>
              <div>
                <h3 className="text-lg font-bold text-slate-800 dark:text-white">Ingen matsedel hittad</h3>
                <p className="text-slate-500 dark:text-slate-400 max-w-xs mx-auto text-sm mt-1">
                  Vi kunde inte hitta någon matsedel för den valda skolan den här veckan. Det kan bero på lov eller att skolan inte har publicerat någon meny än.
                </p>
              </div>
            </div>
          )}
          {menu.map((day) => (
            <div key={day.date} className="bg-white dark:bg-slate-900 rounded-xl shadow-sm border border-slate-200 dark:border-slate-800 overflow-hidden transform transition hover:shadow-md">

              {/* Date Header */}
              <div className="bg-slate-50 dark:bg-slate-800/60 px-6 py-3 border-b border-slate-100 dark:border-slate-800 flex justify-between items-center">
                <h2 className="text-lg font-semibold text-slate-700 dark:text-slate-200 first-letter:capitalize">
                  {format(parseISO(day.date), 'EEEE d MMMM', { locale: sv })}
                </h2>
                <span className="text-xs font-medium px-2 py-1 bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300 rounded-full">Vecka {format(parseISO(day.date), 'w', { locale: sv })}</span>
              </div>

              <div className="grid md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-slate-100 dark:divide-slate-800">

                {/* School Lunch */}
                <div className="p-6 space-y-4">
                  <div className="flex items-center gap-2 mb-2">
                    <div className="w-8 h-8 rounded-full bg-brand-blue/10 text-brand-blue flex items-center justify-center">
                      <ChefHat className="w-5 h-5" />
                    </div>
                    <h3 className="uppercase tracking-wider text-xs font-bold text-slate-400 dark:text-slate-500">Skollunch</h3>
                  </div>

                  <div className="space-y-3">
                    {day.schoolMeals.map((meal, idx) => (
                      <div key={idx} className="text-sm">
                        <span className={`${meal.name === 'Vegetarian' ? 'text-green-600 dark:text-green-400' : 'text-slate-500 dark:text-slate-400'} font-medium text-xs uppercase block mb-1`}>{meal.name}</span>
                        {meal.courses.map((c, i) => (
                          <p key={`${c.id}-${i}`} className="text-slate-800 dark:text-slate-200">
                            {c.name}
                          </p>
                        ))}
                      </div>
                    ))}
                  </div>
                </div>

                {/* Dinner Suggestion */}
                <div className="p-6 bg-brand-yellow/10 dark:bg-brand-yellow/5">
                  <div className="flex items-center justify-between mb-3">
                    <div className="flex items-center gap-2">
                      <div className="w-8 h-8 rounded-full bg-brand-yellow/20 text-brand-dark dark:text-brand-yellow flex items-center justify-center">
                        <Utensils className="w-5 h-5" />
                      </div>
                      <h3 className="uppercase tracking-wider text-xs font-bold text-brand-dark/70 dark:text-brand-yellow/80">Middagsförslag</h3>
                    </div>
                    {day.dinnerSuggestion && (
                      <div className="flex gap-1 items-center">
                        <button
                          onClick={() => setEditingDay(editingDay === day.date ? null : day.date)}
                          className="text-slate-400 hover:text-brand-blue transition-colors p-1"
                          title="Välj rätt manuellt"
                        >
                          <Pencil className="w-4 h-4" />
                        </button>
                        <button
                          onClick={() => regenerateSuggestion(day.date)}
                          className="text-brand-dark/30 hover:text-brand-blue transition-colors p-1"
                          title="Slumpa nytt förslag"
                        >
                          <RefreshCw className="w-5 h-5" />
                        </button>
                        <button
                          onClick={() => toggleDishFavorite(day.dinnerSuggestion!.dish)}
                          className={`transition-colors p-1 ${favoriteDishNames.includes(day.dinnerSuggestion.dish) ? 'text-brand-red fill-brand-red' : 'text-brand-dark/30 hover:text-brand-red'}`}
                          title={favoriteDishNames.includes(day.dinnerSuggestion.dish) ? "Ta bort från favoriter" : "Spara som favoriträtt"}
                        >
                          <Heart className={`w-5 h-5 ${favoriteDishNames.includes(day.dinnerSuggestion.dish) ? 'fill-current' : ''}`} />
                        </button>
                      </div>
                    )}
                  </div>

                  {editingDay === day.date && (
                    <div className="mb-4 p-4 bg-white dark:bg-slate-850 rounded-lg border border-brand-yellow/30 shadow-sm space-y-3 animate-in fade-in slide-in-from-top-1">
                      <div className="flex justify-between items-center">
                        <span className="text-xs font-bold text-slate-400 uppercase tracking-widest">Sök eller skriv egen rätt</span>
                        <button onClick={() => setEditingDay(null)} className="text-slate-400 hover:text-slate-600 dark:hover:text-white">
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                      <input
                        type="text"
                        autoFocus
                        value={editSearchQuery}
                        onChange={(e) => setEditSearchQuery(e.target.value)}
                        placeholder="T.ex. Pasta, Lax..."
                        className="w-full px-3 py-2 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-white rounded-lg text-sm focus:ring-2 focus:ring-brand-blue outline-none"
                      />
                      <div className="max-h-40 overflow-y-auto space-y-1">
                        {[...DEFAULT_DISHES, ...customDishes]
                          .filter(d => d.dish.toLowerCase().includes(editSearchQuery.toLowerCase()))
                          .slice(0, 10)
                          .map((d, i) => (
                            <button
                              key={i}
                              onClick={() => handleSelectManualDish(day.date, d)}
                              className="w-full text-left px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800 text-sm rounded transition-colors flex justify-between items-center group"
                            >
                              <span className="font-medium text-slate-700 dark:text-slate-200">{d.dish}</span>
                              <span className="text-[10px] text-slate-400 opacity-0 group-hover:opacity-100 uppercase tracking-tighter transition-opacity">Välj</span>
                            </button>
                          ))}
                        {editSearchQuery.length > 2 && ![...DEFAULT_DISHES, ...customDishes].some(d => d.dish.toLowerCase() === editSearchQuery.toLowerCase()) && (
                          <button
                            onClick={() => handleSetCustomManualDish(day.date, editSearchQuery)}
                            className="w-full text-left px-3 py-2 hover:bg-brand-blue/5 text-sm rounded transition-colors flex items-center gap-2 text-brand-blue font-medium"
                          >
                            <span>Använd "{editSearchQuery}"</span>
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  {day.dinnerSuggestion && editingDay !== day.date && (
                    <div className="space-y-3">
                      <div>
                        <h4 className="text-lg font-bold text-slate-800 dark:text-white">{day.dinnerSuggestion.dish}</h4>
                        <p className="text-slate-600 dark:text-slate-300 text-sm mt-1">{day.dinnerSuggestion.description}</p>
                      </div>

                      <div className="flex items-center gap-2">
                        {day.dinnerSuggestion.vegetarian && (
                          <span className="inline-flex items-center gap-1 text-xs px-2 py-1 bg-green-100 text-green-700 rounded-full">
                            <Leaf className="w-3 h-3" /> Eko/Veg
                          </span>
                        )}
                        {day.dinnerSuggestion.matchReason && (
                          <span className="text-xs text-slate-400 italic border-l border-slate-300 pl-2">
                            {day.dinnerSuggestion.matchReason}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center justify-between mt-4 pt-4 border-t border-brand-yellow/20">
                        <a
                          href={day.dinnerSuggestion.recipeLink}
                          target="_blank"
                          rel="noreferrer"
                          className="flex items-center gap-1.5 text-sm font-medium text-brand-red hover:text-brand-dark transition-colors group"
                        >
                          <span>Sök recept</span>
                          <ExternalLink className="w-3.5 h-3.5 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
                        </a>

                      </div>
                    </div>
                  )}
                </div>

              </div>
            </div>
          ))}
        </div>







      </main>
    </>
  );
}


