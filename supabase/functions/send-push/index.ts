import { serve } from 'https://deno.land/std@0.177.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import webpush from 'npm:web-push@3.6.7';

const vapidPublicKey = Deno.env.get('VAPID_PUBLIC_KEY')!;
const vapidPrivateKey = Deno.env.get('VAPID_PRIVATE_KEY')!;
const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

webpush.setVapidDetails(
  'mailto:support@flowspaceapp.netlify.app',
  vapidPublicKey,
  vapidPrivateKey
);

serve(async (req) => {
  try {
    const payload = await req.json();
    const { type, record, old_record } = payload;

    // `assigned_to` references employees.id (uuid)
    if (!record || !record.assigned_to) {
      return new Response(JSON.stringify({ message: 'No assigned employee' }), {
        status: 200,
      });
    }

    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    // Look up employee email from `employees` table using `assigned_to` uuid
    const { data: employee, error: empError } = await supabase
      .from('employees')
      .select('email, name')
      .eq('id', record.assigned_to)
      .single();

    if (empError || !employee?.email) {
      return new Response(JSON.stringify({ message: 'Employee email not found' }), {
        status: 200,
      });
    }

    let title = '';
    let body = '';
    const orderCode = record.employee_order_code || 'Order';

    // 1. New Order Assigned
    if (type === 'INSERT') {
      title = `🆕 New Order Assigned (${orderCode})`;
      body = `${record.title || 'New design task'} — Fee: Rs. ${record.employee_fee || 0}`;
    }
    // 2. Order Updated
    else if (type === 'UPDATE') {
      if (old_record?.assigned_to !== record.assigned_to) {
        title = `🆕 New Order Assigned (${orderCode})`;
        body = `${record.title || 'New design task'} — Fee: Rs. ${record.employee_fee || 0}`;
      } else if (
        old_record?.payment_status !== 'Paid' &&
        record.payment_status === 'Paid'
      ) {
        title = `💰 Payout Received (${orderCode})`;
        body = `Rs. ${record.employee_fee || 0} has been marked as Paid!`;
      } else if (
        record.revision_note &&
        old_record?.revision_note !== record.revision_note
      ) {
        title = `✍️ Revision Requested (${orderCode})`;
        body = record.revision_note;
      } else if (
        old_record?.notes !== record.notes ||
        old_record?.status !== record.status
      ) {
        title = `🔄 Order Updated (${orderCode})`;
        body = record.notes
          ? `Note: ${record.notes}`
          : `Status changed to ${record.status}`;
      } else {
        return new Response(JSON.stringify({ message: 'No relevant alert change' }), {
          status: 200,
        });
      }
    }

    if (!title) {
      return new Response(JSON.stringify({ message: 'Skipped' }), { status: 200 });
    }

    // Fetch registered devices for this employee email
    const { data: subscriptions, error } = await supabase
      .from('push_subscriptions')
      .select('*')
      .eq('user_email', employee.email);

    if (error || !subscriptions?.length) {
      return new Response(JSON.stringify({ message: 'No active subscriptions found' }), {
        status: 200,
      });
    }

    const notificationPayload = JSON.stringify({
      title,
      body,
      url: '/',
      tag: `order-${record.id}`,
    });

    const results = await Promise.allSettled(
      subscriptions.map(async (sub) => {
        try {
          await webpush.sendNotification(
            {
              endpoint: sub.endpoint,
              keys: { p256dh: sub.p256dh, auth: sub.auth },
            },
            notificationPayload
          );
        } catch (err: any) {
          if (err.statusCode === 410 || err.statusCode === 404) {
            await supabase.from('push_subscriptions').delete().eq('id', sub.id);
          }
          throw err;
        }
      })
    );

    return new Response(JSON.stringify({ sent: results.length }), { status: 200 });
  } catch (err: any) {
    return new Response(JSON.stringify({ error: err.message }), { status: 500 });
  }
});