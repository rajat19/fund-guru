import { useState, useEffect } from 'react';
import { useScoringConfig } from '@/hooks/useScoringConfig';
import { ScoringWeights } from '@/utils/scoringEngine';
import { Card, CardContent, CardDescription, CardHeader, CardTitle, CardFooter } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { useToast } from '@/hooks/use-toast';
import { Loader2, Settings2, Save } from 'lucide-react';

const FIELDS: Array<{ key: keyof ScoringWeights; label: string; hint: string }> = [
  {
    key: 'consistency',
    label: 'Consistency',
    hint: 'Standing against peers in each of three separate periods.',
  },
  { key: 'cost', label: 'Cost', hint: 'Expense ratio, lower is better.' },
  { key: 'volatility', label: 'Volatility', hint: 'Standard deviation, lower is better.' },
];

export function ScoringConfigSection() {
  const { weights, updateWeights, isUpdating, isLoading } = useScoringConfig();
  const [localWeights, setLocalWeights] = useState<ScoringWeights | null>(null);
  const { toast } = useToast();

  useEffect(() => {
    if (weights) {
      setLocalWeights(weights);
    }
  }, [weights]);

  if (isLoading || !localWeights) {
    return (
      <Card>
        <CardContent className="p-8 flex justify-center">
          <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
        </CardContent>
      </Card>
    );
  }

  const handleChange = (key: keyof ScoringWeights, value: string) => {
    const numValue = parseFloat(value);
    if (Number.isNaN(numValue)) return;
    setLocalWeights((prev) => (prev ? { ...prev, [key]: numValue } : prev));
  };

  const handleSave = async () => {
    if (!localWeights) return;
    try {
      await updateWeights(localWeights);
      toast({
        title: 'Settings Saved',
        description: 'Peer Score weights have been updated globally.',
      });
    } catch (error) {
      toast({
        title: 'Error',
        description: 'Failed to save configuration.',
        variant: 'destructive',
      });
    }
  };

  // Every signal is a 0-100 percentile, so weights summing to 1.0 keep a weight
  // of 0.30 meaning "30% of the score".
  const total = FIELDS.reduce((sum, { key }) => sum + localWeights[key], 0);
  const isBalanced = Math.abs(total - 1.0) < 0.01;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-lg">
          <Settings2 className="h-5 w-5" />
          Peer Score Weights
        </CardTitle>
        <CardDescription>
          These weights apply to actively managed equity funds. Each signal is scored as a
          percentile within the fund&apos;s own peer group, then combined. Index funds, debt and
          hybrid funds use fixed weights, because what separates two liquid funds or two Nifty 50
          trackers is not a matter of preference. Changes take effect immediately across all
          clients.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {FIELDS.map(({ key, label, hint }) => (
            <div key={key} className="space-y-2">
              <Label htmlFor={`weight-${key}`}>{label}</Label>
              <Input
                id={`weight-${key}`}
                type="number"
                step="0.05"
                min="0"
                value={localWeights[key]}
                onChange={(e) => handleChange(key, e.target.value)}
              />
              <p className="text-xs text-muted-foreground">{hint}</p>
            </div>
          ))}
        </div>
      </CardContent>
      <CardFooter className="flex justify-between items-center bg-muted/20 border-t px-6 py-4">
        <div className="text-sm">
          Total:{' '}
          <span className={`font-mono font-bold ${isBalanced ? 'text-green-600' : 'text-orange-500'}`}>
            {total.toFixed(2)}
          </span>
          {!isBalanced && <span className="ml-2 text-muted-foreground">(Recommended: 1.00)</span>}
        </div>
        <Button onClick={handleSave} disabled={isUpdating} className="gap-2">
          {isUpdating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
          Save Configuration
        </Button>
      </CardFooter>
    </Card>
  );
}
