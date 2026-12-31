import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { doc, getDoc, setDoc } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { ScoringWeights, defaultWeights } from '@/utils/scoringEngine';

const CONFIG_DOC_PATH = 'app_config/scoring_weights';

export const useScoringConfig = () => {
  const queryClient = useQueryClient();

  const { data: weights, isLoading } = useQuery<ScoringWeights>({
    queryKey: ['scoringWeights'],
    queryFn: async () => {
      const docRef = doc(db, CONFIG_DOC_PATH);
      const docSnap = await getDoc(docRef);
      // A document saved before the three-signal model has other keys (and a
      // `consistency` that meant something else), so it is only used when it
      // has every key the engine now reads.
      const stored = docSnap.exists() ? (docSnap.data() as Partial<ScoringWeights>) : null;
      if (
        stored &&
        Number.isFinite(stored.consistency) &&
        Number.isFinite(stored.cost) &&
        Number.isFinite(stored.volatility)
      ) {
        return {
          consistency: stored.consistency as number,
          cost: stored.cost as number,
          volatility: stored.volatility as number,
        };
      }
      return defaultWeights;
    },
    staleTime: 1000 * 60 * 60, // 1 hour
  });

  const mutation = useMutation({
    mutationFn: async (newWeights: ScoringWeights) => {
      const docRef = doc(db, CONFIG_DOC_PATH);
      await setDoc(docRef, newWeights);
      return newWeights;
    },
    onSuccess: (newWeights) => {
      queryClient.setQueryData(['scoringWeights'], newWeights);
    },
  });

  return {
    weights: weights || defaultWeights,
    isLoading,
    updateWeights: mutation.mutateAsync,
    isUpdating: mutation.isPending,
  };
};
